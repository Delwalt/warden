import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApiKey } from "@/agents/keys";
import {
  clearDashboardSessionsForTests,
  createDashboardSession,
  DASHBOARD_SESSION_COOKIE,
} from "@/auth/dashboard";
import { POST as approve } from "@/app/api/approvals/[id]/approve/route";
import { CredentialRepository } from "@/credentials/repository";
import { CredentialService } from "@/credentials/service";
import { auditLogs } from "@/db/schema";
import * as schema from "@/db/schema";
import { grantApp } from "@/grants/repository";
import { loadConnectedRegistry } from "@/mcp/execute-tool";
import { createMcpRequestHandler } from "@/mcp/server";
import { createPolicyEngine } from "@/policy/engine";
import { replacePolicyDocument } from "@/policy/repository";

const SECRET = "PAN ABCDE1234F";
let directory: string;
let databasePath: string;
let agentKey: string;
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

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "warden-approved-audit-"));
  databasePath = join(directory, "warden.db");
  process.env.DATABASE_URL = databasePath;
  process.env.WARDEN_ENCRYPTION_KEY = "0a".repeat(32);
  process.env.WARDEN_APP_DEFINITIONS_EXTRA_DIR = "./tests/fixtures/test-apps";
  clearDashboardSessionsForTests();
  sessionCookie = `${DASHBOARD_SESSION_COOKIE}=${createDashboardSession()}`;
  const { sqlite, database } = open();
  migrate(database, { migrationsFolder: "./drizzle" });
  const agent = createApiKey(database, "Courier");
  agentKey = agent.plaintext;
  new CredentialService(new CredentialRepository(database)).store("notes", {
    type: "token",
    token: "t",
  });
  grantApp(database, agent.id, "notes");
  replacePolicyDocument(database, agent.id, {
    rules: [{ tool: "notes_search", decision: "require-approval" }],
  });
  sqlite.close();
});

afterEach(() => {
  clearDashboardSessionsForTests();
  delete process.env.WARDEN_APP_DEFINITIONS_EXTRA_DIR;
  rmSync(directory, { recursive: true, force: true });
  for (const [name, value] of [
    ["DATABASE_URL", previous.database],
    ["WARDEN_ENCRYPTION_KEY", previous.key],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

it("redacts sensitive parameters in the record of a call run on approval", async () => {
  const { sqlite, database } = open();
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
        params: { name: "notes_search", arguments: { query: SECRET } },
      }),
    }),
  );
  const held = JSON.parse((await response.json()).result.content[0].text);
  expect(held).toMatchObject({ status: "pending_approval" });

  await approve(
    new Request("http://warden.test/approve", {
      method: "POST",
      headers: { cookie: sessionCookie },
    }),
    { params: Promise.resolve({ id: String(held.approvalId) }) },
  );

  const rows = database.select().from(auditLogs).all();
  sqlite.close();
  expect(rows.length).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(rows)).not.toContain("ABCDE1234F");
}, 40_000);
