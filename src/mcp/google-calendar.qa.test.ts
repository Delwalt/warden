import { replacePolicyDocument } from "../policy/repository";
import { grantApp } from "../grants/repository";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agents, integrations } from "../db/schema";
import * as schema from "../db/schema";
import { encrypt } from "../lib/crypto";
import { handleMcpRequest } from "./server";

const ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

// AC3/AC4 and QA scenarios 3-4 require that a connected Google
// Calendar account's declared tools are advertised by, and dispatchable
// through, the actual MCP server the agent talks to (src/app/mcp/route.ts ->
// handleMcpRequest). Only that production entry point counts as evidence —
// exercising AppRegistry/OAuthFlow in isolation does not prove the tools are
// reachable by an MCP client.
const API_KEY = "-qa-key";

describe("Google Calendar exposure through the live MCP server", () => {
  let directory: string;
  let previousDatabaseUrl: string | undefined;
  let previousEncryptionKey: string | undefined;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "warden--"));
    previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = join(directory, "warden.db");
    previousEncryptionKey = process.env.WARDEN_ENCRYPTION_KEY;
    process.env.WARDEN_ENCRYPTION_KEY = ENCRYPTION_KEY;

    const sqlite = new Database(process.env.DATABASE_URL);
    sqlite.pragma("foreign_keys = ON");
    const database: BetterSQLite3Database<typeof schema> = drizzle(sqlite, {
      schema,
    });
    migrate(database, { migrationsFolder: "./drizzle" });
    const agent = database
      .insert(agents)
      .values({
        apiKeyHash: createHash("sha256").update(API_KEY).digest("hex"),
        name: "QA agent",
        createdAt: new Date("2026-09-02T00:00:00.000Z"),
      })
      .returning({ id: agents.id })
      .get();
    // Exposure is explicit: an agent sees an app's tools only once granted.
    grantApp(database, agent.id, "google-calendar");
    sqlite.close();
  });

  afterEach(() => {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousEncryptionKey === undefined)
      delete process.env.WARDEN_ENCRYPTION_KEY;
    else process.env.WARDEN_ENCRYPTION_KEY = previousEncryptionKey;
    rmSync(directory, { recursive: true, force: true });
  });

  // gates tools/list and dispatch on connection status, so a Calendar
  // account must be connected before its tools are advertised, dispatchable, or
  // schema-validated. Inserting an active integration row is what "connected"
  // means (CredentialService.status -> integrations.status === "active").
  // Deny by default: dispatching needs a rule that permits the tool. These
  // suites are about credential injection and schema validation, so the policy
  // is set out of their way rather than being the thing under test.
  function allowTool(tool: string): void {
    const sqlite = new Database(process.env.DATABASE_URL!);
    sqlite.pragma("foreign_keys = ON");
    const database: BetterSQLite3Database<typeof schema> = drizzle(sqlite, {
      schema,
    });
    const agentId = database.select().from(agents).get()!.id;
    replacePolicyDocument(database, agentId, {
      rules: [{ tool, decision: "allow" }],
    });
    sqlite.close();
  }

  function connectCalendar() {
    const sqlite = new Database(process.env.DATABASE_URL!);
    sqlite.pragma("foreign_keys = ON");
    const database: BetterSQLite3Database<typeof schema> = drizzle(sqlite, {
      schema,
    });
    database
      .insert(integrations)
      .values({
        type: "google-calendar",
        encryptedCredentials: encrypt(
          JSON.stringify({
            type: "oauth2",
            accessToken: "calendar-access-token",
            refreshToken: "calendar-refresh-token",
          }),
        ),
        status: "active",
      })
      .run();
    sqlite.close();
  }

  it("advertises every declared google_calendar_* tool via tools/list", async () => {
    connectCalendar();
    const response = await handleMcpRequest(
      new Request("http://warden.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
      }),
    );

    const body = await response.json();
    const names: string[] = body.result.tools.map(
      (tool: { name: string }) => tool.name,
    );

    expect(names).toEqual(
      expect.arrayContaining([
        "google_calendar_list_calendars",
        "google_calendar_list_events",
        "google_calendar_get_event",
        "google_calendar_create_event",
        "google_calendar_update_event",
        "google_calendar_delete_event",
      ]),
    );
  });

  it("dispatches a declared Calendar tool call instead of reporting unknown_tool", async () => {
    connectCalendar();
    const response = await handleMcpRequest(
      new Request("http://warden.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "google_calendar_list_calendars",
            arguments: {},
          },
        }),
      }),
    );

    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);

    expect(payload.error?.code).not.toBe("unknown_tool");
  });

  it("sends the stored OAuth access token to the provider when dispatching a Calendar tool", async () => {
    connectCalendar();
    allowTool("google_calendar_*");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ items: [{ id: "primary" }] }), {
        status: 200,
      }),
    );

    const response = await handleMcpRequest(
      new Request("http://warden.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "google_calendar_list_calendars",
            arguments: {},
          },
        }),
      }),
    );

    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0]!;
    expect((init?.headers as Record<string, string>)?.["Authorization"]).toBe(
      "Bearer calendar-access-token",
    );
    expect(payload).toMatchObject({
      status: "success",
      result: { items: [{ id: "primary" }] },
      policy: expect.anything(),
    });
    fetchSpy.mockRestore();
  });

  it("rejects a schema-invalid Calendar tool call before any provider request", async () => {
    connectCalendar();
    allowTool("google_calendar_*");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const response = await handleMcpRequest(
      new Request("http://warden.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            // google_calendar_get_event requires calendar_id and event_id.
            name: "google_calendar_get_event",
            arguments: {},
          },
        }),
      }),
    );

    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);

    expect(payload.error?.code).toBe("invalid_parameters");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
