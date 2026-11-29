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
import { listCatalogApps } from "../catalog/service";
import { oauthClientKey } from "../oauth/service";
import { handleMcpRequest } from "./server";

const ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

// AC3/AC4/AC5 and their matching QA scenarios require that a
// connected Gmail account's declared tools are advertised by, and
// dispatchable through, the actual MCP server the agent talks to
// (src/app/mcp/route.ts -> handleMcpRequest), using the generic
// AppRegistry/DefinitionIntegration path rather than the legacy
// src/integrations/gmail SDK integration. Only that production entry point
// counts as evidence — exercising the registry or dispatcher in isolation
// does not prove Gmail is reachable by an MCP client through the live server.
const API_KEY = "-qa-key";

describe("Gmail exposure through the live MCP server", () => {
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
        createdAt: new Date("2026-09-03T00:00:00.000Z"),
      })
      .returning({ id: agents.id })
      .get();
    // Exposure is explicit: an agent sees an app's tools only once granted.
    grantApp(database, agent.id, "gmail");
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

  // gates tools/list and dispatch on connection status, so a Gmail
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

  function storeCredentials(type: string, payload: Record<string, unknown>) {
    const sqlite = new Database(process.env.DATABASE_URL!);
    sqlite.pragma("foreign_keys = ON");
    const database: BetterSQLite3Database<typeof schema> = drizzle(sqlite, {
      schema,
    });
    database
      .insert(integrations)
      .values({
        type,
        encryptedCredentials: encrypt(JSON.stringify(payload)),
        status: "active",
      })
      .run();
    sqlite.close();
  }

  function connectGmail(overrides: Record<string, unknown> = {}) {
    storeCredentials("gmail", {
      type: "oauth2",
      accessToken: "gmail-access-token",
      refreshToken: "gmail-refresh-token",
      ...overrides,
    });
  }

  // The client id and secret live beside the account record rather than inside
  // it (see oauthClientKey); a refresh cannot be attempted without them.
  function saveOAuthClient() {
    storeCredentials(oauthClientKey("gmail"), {
      type: "oauth2",
      clientId: "gmail-client-id",
      clientSecret: "gmail-client-secret",
    });
  }

  // Reads the token this dispatch actually put on the wire to Gmail, which is
  // the only thing that settles whether a refresh happened.
  function bearerSentToGmail(
    calls: readonly (readonly unknown[])[],
  ): string | undefined {
    const call = calls.find(([input]) =>
      String(input).includes("gmail.googleapis.com"),
    );
    return (
      (call?.[1] as RequestInit | undefined)?.headers as
        | Record<string, string>
        | undefined
    )?.["Authorization"];
  }

  function call(name: string, args: Record<string, unknown>, id = 1) {
    return handleMcpRequest(
      new Request("http://warden.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
    );
  }

  it("advertises every declared gmail_* tool via tools/list", async () => {
    connectGmail();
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
        "gmail_search",
        "gmail_read",
        "gmail_draft",
        "gmail_send",
        "gmail_list_labels",
      ]),
    );
  });

  it("dispatches a declared Gmail tool call instead of reporting unknown_tool", async () => {
    connectGmail();
    const response = await call("gmail_list_labels", {}, 2);

    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);

    expect(payload.error?.code).not.toBe("unknown_tool");
  });

  it("sends the stored OAuth access token to Gmail when dispatching a tool", async () => {
    connectGmail();
    allowTool("gmail_list_labels");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ labels: [{ id: "INBOX" }] }), {
        status: 200,
      }),
    );

    const response = await call("gmail_list_labels", {}, 3);
    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0]!;
    expect((init?.headers as Record<string, string>)?.["Authorization"]).toBe(
      "Bearer gmail-access-token",
    );
    expect(payload).toMatchObject({
      status: "success",
      result: { labels: [{ id: "INBOX" }] },
      policy: expect.anything(),
    });
    fetchSpy.mockRestore();
  });

  it("rejects a schema-invalid Gmail tool call before any provider request", async () => {
    connectGmail();
    allowTool("gmail_read");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // gmail_read requires messageId.
    const response = await call("gmail_read", {}, 4);
    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);

    expect(payload.error?.code).toBe("invalid_parameters");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("rejects a Gmail tool call without a connected account before any provider request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // No integration row inserted: Gmail is not connected. gates
    // exposure on connection status, so the tool is never advertised and the
    // call fails at the exposure gate (unknown_tool) rather than later at
    // credential resolution. The safety guarantee still holds — an unconnected
    // account makes no upstream request.
    const response = await call("gmail_list_labels", {}, 5);
    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);

    expect(payload.status).toBe("error");
    expect(payload.error?.code).toBe("unknown_tool");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  // A Google access token lasts one hour. Nothing on the dispatch path used to
  // check its expiry, so after that hour every Gmail and Calendar call went out
  // with a dead bearer token and came back 401 — until somebody reconnected in
  // the console and bought another hour. OAuthFlow.credentialsForUse held the
  // working refresh the whole time and had no caller. These two cover the fix
  // through the live MCP server, because a unit test of the refresh in
  // isolation is exactly the evidence that already existed and proved nothing.
  it("refreshes an expired access token and dispatches with the new one", async () => {
    connectGmail({
      accessToken: "expired-access-token",
      expiresAt: Date.now() - 60_000,
    });
    saveOAuthClient();
    allowTool("gmail_list_labels");

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) =>
        String(input).includes("oauth2.googleapis.com/token")
          ? new Response(
              JSON.stringify({
                access_token: "refreshed-access-token",
                expires_in: 3599,
                token_type: "Bearer",
              }),
              { status: 200 },
            )
          : new Response(JSON.stringify({ labels: [{ id: "INBOX" }] }), {
              status: 200,
            }),
      );

    const response = await call("gmail_list_labels", {}, 6);
    const payload = JSON.parse((await response.json()).result.content[0].text);

    expect(bearerSentToGmail(fetchSpy.mock.calls)).toBe(
      "Bearer refreshed-access-token",
    );
    expect(payload).toMatchObject({
      status: "success",
      result: { labels: [{ id: "INBOX" }] },
    });
    fetchSpy.mockRestore();
  });

  it("reports that a reconnect is needed when an expired token cannot be refreshed", async () => {
    // Expired with no refresh token: the only honest answer is "reconnect".
    // Sending it upstream anyway would return a 401 that reads as Gmail
    // refusing the account, which is where the hour of debugging went.
    connectGmail({
      accessToken: "expired-access-token",
      refreshToken: undefined,
      expiresAt: Date.now() - 60_000,
    });
    saveOAuthClient();
    allowTool("gmail_list_labels");

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const response = await call("gmail_list_labels", {}, 7);
    const payload = JSON.parse((await response.json()).result.content[0].text);

    expect(payload.error?.code).toBe("authentication_error");
    expect(payload.error?.message).toMatch(/reconnection is required/iu);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("records a revoked grant so the console can say a reconnect is owed", async () => {
    // The whole journey in one test, because every piece of it passed on its
    // own while the thing they add up to did not: the agent calls, Google
    // refuses the refresh, and the operator has to find out from the console
    // rather than from an agent transcript nobody is reading.
    connectGmail({
      accessToken: "expired-access-token",
      expiresAt: Date.now() - 60_000,
    });
    saveOAuthClient();
    allowTool("gmail_list_labels");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "invalid_grant",
          error_description: "Token has been expired or revoked.",
        }),
        { status: 400 },
      ),
    );

    const response = await call("gmail_list_labels", {}, 8);
    const payload = JSON.parse((await response.json()).result.content[0].text);

    // The agent is told, in a sentence that names the actual problem.
    expect(payload.error?.code).toBe("authentication_error");
    expect(payload.error?.message).toMatch(/expired or revoked/iu);
    // Nothing was sent to Gmail with a token already known to be dead.
    expect(
      fetchSpy.mock.calls.some(([input]) =>
        String(input).includes("gmail.googleapis.com"),
      ),
    ).toBe(false);
    fetchSpy.mockRestore();

    // And the failure outlives the call: the app still reads as connected, but
    // now carries the reason the console puts a Reconnect button next to.
    const gmail = (await listCatalogApps()).find((app) => app.id === "gmail");
    expect(gmail?.status).toBe("connected");
    expect(gmail?.reconnectReason).toMatch(/expired or revoked/iu);
  });
});
