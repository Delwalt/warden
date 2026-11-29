import { unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DASHBOARD_SESSION_COOKIE,
  clearDashboardSessionsForTests,
  createDashboardSession,
} from "@/auth/dashboard";
import { agents } from "@/db/schema";
import * as schema from "@/db/schema";
import { grantApp, listGrants } from "@/grants/repository";
import { loadPolicyDocument } from "@/policy/repository";
import { GET } from "../api-keys/[id]/grants/route";
import { PUT } from "./route";

// One Save on the agent policy page: grants and rules travel together and
// land together, or not at all.
describe("PUT /api/policies with grants", () => {
  let databasePath: string;
  let sessionCookie: string;
  let originalDatabaseUrl: string | undefined;
  let agentId: number;

  beforeEach(() => {
    databasePath = join(tmpdir(), `warden-policies-${randomUUID()}.db`);
    originalDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databasePath;
    process.env.WARDEN_APP_DEFINITIONS_EXTRA_DIR = "./tests/fixtures/test-apps";
    const sqlite = new Database(databasePath);
    const database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    agentId = database
      .insert(agents)
      .values({ apiKeyHash: "hash", name: "Courier", createdAt: new Date() })
      .returning({ id: agents.id })
      .get().id;
    grantApp(database, agentId, "gitea");
    sqlite.close();

    clearDashboardSessionsForTests();
    sessionCookie = `${DASHBOARD_SESSION_COOKIE}=${createDashboardSession()}`;
  });

  afterEach(() => {
    clearDashboardSessionsForTests();
    delete process.env.WARDEN_APP_DEFINITIONS_EXTRA_DIR;
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    unlinkSync(databasePath);
  });

  function save(body: Record<string, unknown>): Promise<Response> {
    return PUT(
      new Request("https://warden.test/api/policies", {
        method: "PUT",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify({ agentId, ...body }),
      }),
    );
  }

  function stored() {
    const sqlite = new Database(databasePath, { readonly: true });
    const database = drizzle(sqlite, { schema });
    const result = {
      grants: listGrants(database, agentId).map((grant) => grant.appId),
      rules: loadPolicyDocument(database, agentId).rules,
    };
    sqlite.close();
    return result;
  }

  const rules = (tool: string) =>
    JSON.stringify({ rules: [{ tool, decision: "allow" }] });

  it("writes grants and rules together", async () => {
    const response = await save({
      source: rules("gmail_search"),
      appIds: ["gmail"],
    });
    expect(response.status).toBe(200);
    expect(stored()).toEqual({
      grants: ["gmail"],
      rules: [{ tool: "gmail_search", decision: "allow" }],
    });
  });

  it("changes neither when the rule document is invalid", async () => {
    const response = await save({ source: "{ not json", appIds: ["gmail"] });
    expect(response.status).toBe(400);
    expect(stored()).toEqual({ grants: ["gitea"], rules: [] });
  });

  it("changes neither when an app does not exist", async () => {
    const response = await save({
      source: rules("gmail_search"),
      appIds: ["gmail", "nope"],
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Unknown app(s): nope.",
    });
    expect(stored()).toEqual({ grants: ["gitea"], rules: [] });
  });

  // Granting an app grants its first connection, stored under that slug;
  // a row written before connections, naming the app, still reads as granted.
  it("stores a granted app as its first connection, and still reads an old app-id grant", async () => {
    const sqlite = new Database(databasePath);
    grantApp(drizzle(sqlite, { schema }), agentId, "status-board");
    sqlite.close();

    const listed = await GET(
      new Request(`https://warden.test/api/api-keys/${agentId}/grants`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: String(agentId) }) },
    );
    const connections = (await listed.json()).connections as {
      slug: string;
      appId: string;
      granted: boolean;
    }[];
    // Status Board signs in with nothing, so its first connection exists
    // already, as `status`; the grant row still names the app id.
    expect(
      connections.find((connection) => connection.appId === "status-board"),
    ).toMatchObject({ slug: "status", granted: true });

    const response = await save({
      source: rules("google_calendar_list_events"),
      appIds: ["google-calendar", "status-board"],
    });
    expect(response.status).toBe(200);
    expect(stored().grants.sort()).toEqual(["google_calendar", "status"]);
  });

  it("leaves grants alone when none are sent", async () => {
    const response = await save({ source: rules("gitea_list_repos") });
    expect(response.status).toBe(200);
    expect(stored().grants).toEqual(["gitea"]);
  });
});
