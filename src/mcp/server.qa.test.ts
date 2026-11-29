import { grantApp } from "../grants/repository";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  agents,
  integrations,
  policies,
  rateLimitCounters,
} from "../db/schema";
import * as schema from "../db/schema";
import { gmailFixtureTools } from "@/test-support/gmail-tools";
import { IntegrationRegistry } from "../integrations/registry";
import type { Integration, IntegrationResult } from "../integrations/types";
import { createPolicyEngine } from "../policy/engine";
import { createMcpRequestHandler } from "./server";

const API_KEY = "qa-agent-key";
const NOW = new Date("2026-08-30T12:00:00.000Z");

describe("MCP acceptance boundaries", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let agentId: number;
  let execute: Mock<Integration["execute"]>;
  let handler: (request: Request) => Promise<Response>;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    agentId = database
      .insert(agents)
      .values({
        apiKeyHash: createHash("sha256").update(API_KEY).digest("hex"),
        name: "QA agent",
        createdAt: NOW,
      })
      .returning({ id: agents.id })
      .get().id;
    // Exposure is explicit: an agent sees an app's tools only once granted.
    grantApp(database, agentId, "gmail");

    execute = vi.fn(async (): Promise<IntegrationResult> => ({
      ok: true,
      data: { messages: [] },
    }));
    const gmail: Integration = {
      type: "gmail",
      authType: "oauth2",
      getTools: () => gmailFixtureTools,
      execute,
      refreshToken: async (credentials) => ({ ok: true, data: credentials }),
    };
    const registry = new IntegrationRegistry();
    registry.register(gmail);
    handler = createMcpRequestHandler({
      database,
      registry,
      policyEngine: createPolicyEngine(database, { now: () => NOW }),
      decryptCredentials: (value) => value,
      now: () => NOW,
    });
  });

  afterEach(() => sqlite.close());

  it("authenticates request metadata and preserves every Gmail input schema", async () => {
    const response = await post(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      },
      { "x-api-key": API_KEY },
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    const expected = gmailFixtureTools.map(
      ({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema,
      }),
    );
    // Gmail's tools, then Warden's own way to wait on a held call.
    expect(body.result.tools).toMatchObject([
      ...expected,
      { name: "warden_wait_for_approval" },
    ]);
    expect(body.result.tools).toHaveLength(expected.length + 1);
  });

  it("executes below a rate limit and reports the persisted remaining count", async () => {
    database
      .insert(policies)
      .values({
        agentId,
        toolPattern: "gmail_search",
        decisionType: "rate-limit",
        parameters: { limit: 2 },
      })
      .run();
    database
      .insert(integrations)
      .values({
        type: "gmail",
        encryptedCredentials: JSON.stringify({
          type: "oauth2",
          refreshToken: "refresh-token",
        }),
        status: "active",
      })
      .run();

    const response = await post({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "gmail_search", arguments: { query: "is:unread" } },
    });
    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);

    expect(execute).toHaveBeenCalledOnce();
    expect(payload).toMatchObject({
      status: "success",
      policy: {
        ruleMatched: "gmail_search",
        limitsRemaining: 1,
        resetsAt: "2026-08-31T00:00:00.000Z",
      },
    });
    expect(database.select().from(rateLimitCounters).get()?.count).toBe(1);
  });

  it("exposes the authenticated SSE channel required for HTTP agents", async () => {
    const response = await handler(
      new Request("http://warden.test/mcp", {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          authorization: `Bearer ${API_KEY}`,
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    await response.body?.cancel();
  });

  function post(
    body: unknown,
    authentication: Record<string, string> = {
      authorization: `Bearer ${API_KEY}`,
    },
  ): Promise<Response> {
    return handler(
      new Request("http://warden.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...authentication,
        },
        body: JSON.stringify(body),
      }),
    );
  }
});
