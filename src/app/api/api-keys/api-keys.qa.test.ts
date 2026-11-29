import { grantApp } from "@/grants/repository";
import { unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agents } from "@/db/schema";
import * as schema from "@/db/schema";
import { gmailFixtureTools } from "@/test-support/gmail-tools";
import { IntegrationRegistry } from "@/integrations/registry";
import { createMcpRequestHandler } from "@/mcp/server";
import { createPolicyEngine } from "@/policy/engine";
import {
  DASHBOARD_SESSION_COOKIE,
  clearDashboardSessionsForTests,
  createDashboardSession,
} from "@/auth/dashboard";
import { DELETE } from "./[id]/route";
import { GET, POST } from "./route";

describe("named API key dashboard routes", () => {
  let databasePath: string;
  let sessionCookie: string;
  let originalDatabaseUrl: string | undefined;

  beforeEach(() => {
    databasePath = join(tmpdir(), `warden-api-keys-${randomUUID()}.db`);
    originalDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databasePath;
    const sqlite = new Database(databasePath);
    migrate(drizzle(sqlite), { migrationsFolder: "./drizzle" });
    sqlite.close();

    clearDashboardSessionsForTests();
    sessionCookie = `${DASHBOARD_SESSION_COOKIE}=${createDashboardSession()}`;
  });

  afterEach(() => {
    clearDashboardSessionsForTests();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    unlinkSync(databasePath);
  });

  it("reveals a plaintext key only in its creation response and persists only its hash", async () => {
    const created = await POST(
      new Request("https://warden.test/api/api-keys", {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "QA discovery agent" }),
      }),
    );
    const creationBody = (await created.json()) as {
      key: { id: number; name: string; plaintext: string };
    };

    expect(created.status).toBe(201);
    expect(creationBody.key).toMatchObject({ name: "QA discovery agent" });
    expect(creationBody.key.plaintext).toMatch(/^wdn_[A-Za-z0-9_-]{43}$/);

    const listed = await GET(
      new Request("https://warden.test/api/api-keys", {
        headers: { cookie: sessionCookie },
      }),
    );
    const listBody = (await listed.json()) as {
      keys: Array<{ id: number; name: string; createdAt: string }>;
    };
    expect(JSON.stringify(listBody)).not.toContain(creationBody.key.plaintext);
    expect(listBody.keys).toEqual([
      expect.objectContaining({
        id: creationBody.key.id,
        name: "QA discovery agent",
      }),
    ]);

    const sqlite = new Database(databasePath, { readonly: true });
    const stored = drizzle(sqlite).select().from(agents).get();
    sqlite.close();
    expect(stored?.apiKeyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(creationBody.key.plaintext);

    const mcpSqlite = new Database(databasePath);
    const mcpDatabase = drizzle(mcpSqlite, { schema });
    const registry = new IntegrationRegistry();
    registry.register({
      type: "gmail",
      authType: "oauth2",
      getTools: () => gmailFixtureTools,
      execute: async () => ({ ok: true, data: {} }),
      refreshToken: async (credentials) => ({ ok: true, data: credentials }),
    });
    // The key authenticates, but exposure is a separate grant: without this the
    // new key would discover nothing, which is the subject of its own test.
    grantApp(mcpDatabase, stored!.id, "gmail");
    const mcpHandler = createMcpRequestHandler({
      database: mcpDatabase,
      registry,
      policyEngine: createPolicyEngine(mcpDatabase),
    });
    const discovery = await mcpHandler(
      new Request("https://warden.test/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${creationBody.key.plaintext}`,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
      }),
    );
    expect(discovery.status).toBe(200);
    const discoveryBody = (await discovery.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(discoveryBody.result.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "gmail_search" }),
      ]),
    );

    const deleted = await DELETE(
      new Request(`https://warden.test/api/api-keys/${creationBody.key.id}`, {
        method: "DELETE",
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: String(creationBody.key.id) }) },
    );
    expect(deleted.status).toBe(204);
    const listedAfterDeletion = await GET(
      new Request("https://warden.test/api/api-keys", {
        headers: { cookie: sessionCookie },
      }),
    );
    await expect(listedAfterDeletion.json()).resolves.toEqual({ keys: [] });

    const rejected = await mcpHandler(
      new Request("https://warden.test/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${creationBody.key.plaintext}`,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
      }),
    );
    mcpSqlite.close();
    expect(rejected.status).toBe(401);
  });
});
