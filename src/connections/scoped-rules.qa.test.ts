import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiKey } from "@/agents/keys";
import {
  clearDashboardSessionsForTests,
  createDashboardSession,
  DASHBOARD_SESSION_COOKIE,
} from "@/auth/dashboard";
import { POST as approve } from "@/app/api/approvals/[id]/approve/route";
import { CredentialRepository } from "@/credentials/repository";
import { CredentialService } from "@/credentials/service";
import { approvals, connections } from "@/db/schema";
import * as schema from "@/db/schema";
import { decrypt } from "@/lib/crypto";
import { grantApp } from "@/grants/repository";
import { loadConnectedRegistry } from "@/mcp/execute-tool";
import { createMcpRequestHandler } from "@/mcp/server";
import { createPolicyEngine } from "@/policy/engine";
import type { PolicyDocument } from "@/policy/document";
import { replacePolicyDocument } from "@/policy/repository";

describe("rules are scoped to a connection", () => {
  let directory: string;
  let databasePath: string;
  let agentKey: string;
  let agentId: number;
  let sessionCookie: string;
  const previous = {
    database: process.env.DATABASE_URL,
    key: process.env.WARDEN_ENCRYPTION_KEY,
  };

  function open() {
    const sqlite = new Database(databasePath);
    sqlite.pragma("foreign_keys = ON");
    return { sqlite, database: drizzle(sqlite, { schema }) };
  }

  function rules(document: PolicyDocument): void {
    const { sqlite, database } = open();
    replacePolicyDocument(database, agentId, document);
    sqlite.close();
  }

  async function call(tool: string): Promise<Record<string, unknown>> {
    const { sqlite, database } = open();
    try {
      const handler = createMcpRequestHandler({
        database,
        registry: await loadConnectedRegistry(database),
        policyEngine: createPolicyEngine(database),
        notifyPendingApproval: async () => {},
      });
      const response = await handler(
        new Request("http://warden.test/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${agentKey}`,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: tool, arguments: {} },
          }),
        }),
      );
      const body = await response.json();
      return JSON.parse(body.result.content[0].text);
    } finally {
      sqlite.close();
    }
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "warden-scoped-rules-"));
    databasePath = join(directory, "warden.db");
    process.env.DATABASE_URL = databasePath;
    process.env.WARDEN_ENCRYPTION_KEY = "0a".repeat(32);
    clearDashboardSessionsForTests();
    sessionCookie = `${DASHBOARD_SESSION_COOKIE}=${createDashboardSession()}`;

    const { sqlite, database } = open();
    migrate(database, { migrationsFolder: "./drizzle" });
    const agent = createApiKey(database, "Courier");
    agentKey = agent.plaintext;
    agentId = agent.id;
    const credentials = new CredentialService(
      new CredentialRepository(database),
    );
    const token = {
      type: "oauth2" as const,
      accessToken: "a",
      refreshToken: "r",
    };
    credentials.store("gmail", token);
    credentials.store("gmail_office", token);
    database
      .insert(connections)
      .values({
        slug: "gmail_office",
        appId: "gmail",
        name: "Gmail Office",
        createdAt: new Date(),
      })
      .run();
    grantApp(database, agentId, "gmail");
    grantApp(database, agentId, "gmail_office");
    sqlite.close();
  });

  afterEach(() => {
    clearDashboardSessionsForTests();
    rmSync(directory, { recursive: true, force: true });
    for (const [name, value] of [
      ["DATABASE_URL", previous.database],
      ["WARDEN_ENCRYPTION_KEY", previous.key],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("does not let a gmail_* rule written for the first account reach the second", async () => {
    rules({ rules: [{ tool: "gmail_*", decision: "require-approval" }] });

    await expect(call("gmail_list_labels")).resolves.toMatchObject({
      status: "pending_approval",
    });
    await expect(call("gmail_office_list_labels")).resolves.toMatchObject({
      status: "denied",
      error: { code: "policy_denied" },
      policy: { ruleMatched: null },
    });
  });

  it("applies a rule that names the connection, and records which account on the hold", async () => {
    rules({
      rules: [
        { tool: "gmail_*", decision: "allow" },
        {
          tool: "gmail_office_*",
          connection: "gmail_office",
          decision: "require-approval",
        },
      ],
    });

    const held = await call("gmail_office_list_labels");
    expect(held).toMatchObject({ status: "pending_approval", app: "gmail" });

    const { sqlite, database } = open();
    const row = database.select().from(approvals).get()!;
    sqlite.close();
    expect(JSON.parse(decrypt(String(row.requestDetails)))).toMatchObject({
      tool: "gmail_office_list_labels",
      app: "gmail",
      connection: "gmail_office",
      connectionName: "Gmail Office",
      rule: "gmail_office_*",
    });
  });

  it("refuses at approval when only a first-account rule is left", async () => {
    rules({
      rules: [
        {
          tool: "gmail_office_list_labels",
          connection: "gmail_office",
          decision: "require-approval",
        },
      ],
    });
    const held = await call("gmail_office_list_labels");
    expect(held).toMatchObject({ status: "pending_approval" });

    rules({ rules: [{ tool: "gmail_*", decision: "allow" }] });
    const response = await approve(
      new Request("http://warden.test/approve", {
        method: "POST",
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: String(held.approvalId) }) },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      status: "denied",
      reason: expect.stringContaining("Policy no longer permits"),
    });
  });
});
