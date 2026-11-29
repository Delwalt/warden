import { grantApp } from "../grants/repository";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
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
import { z } from "zod";
import {
  agents,
  approvals,
  auditLogs,
  integrations,
  policies,
} from "../db/schema";
import * as schema from "../db/schema";
import { encrypt } from "../lib/crypto";
import { IntegrationRegistry } from "../integrations/registry";
import type {
  Integration,
  IntegrationResult,
  IntegrationTool,
} from "../integrations/types";
import { createPolicyEngine } from "../policy/engine";
import { replacePolicyDocument } from "../policy/repository";
import { createMcpRequestHandler } from "./server";
import { handleMcpRequest } from "./server";

// completes the path "connected app definition -> governed agent tool
// call". These tests exercise the *governance* half at the MCP boundary the
// agent actually talks to: policy denial, rate-limiting, and required approval
// must be enforced BEFORE any external execution, and every dispatch — allowed
// or blocked — must leave an audit record. The /20 suites cover exposure
// and credential injection for the real Gmail/Calendar definitions; here the
// upstream is a stub integration so we can assert exactly when it is (not)
// called.

const API_KEY = "-pipeline-key";
const NOW = new Date("2026-09-03T12:00:00.000Z");

describe("policy enforcement + audit through the MCP handler", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let agentId: number;
  let execute: Mock<Integration["execute"]>;
  let handler: (request: Request) => Promise<Response>;

  const DEMO_TOOL = "demo_action";

  function stubTool(): IntegrationTool {
    const parameters = z.object({}).passthrough();
    const returns = z.object({}).passthrough();
    return {
      name: DEMO_TOOL,
      description: "A stub tool whose upstream we can observe.",
      parameters,
      returns,
      inputSchema: z.toJSONSchema(parameters),
      outputSchema: z.toJSONSchema(returns),
    };
  }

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
    grantApp(database, agentId, "demo");

    execute = vi.fn(async (): Promise<IntegrationResult> => ({
      ok: true,
      data: { ok: 1 },
    }));
    const integration: Integration = {
      type: "demo",
      authType: "oauth2",
      getTools: () => [stubTool()],
      execute,
      refreshToken: async (credentials) => ({ ok: true, data: credentials }),
    };
    const registry = new IntegrationRegistry();
    registry.register(integration);
    handler = createMcpRequestHandler({
      database,
      registry,
      policyEngine: createPolicyEngine(database, { now: () => NOW }),
      decryptCredentials: (value) => value,
      now: () => NOW,
    });
  });

  afterEach(() => sqlite.close());

  function call(id: number, args: Record<string, unknown> = {}) {
    return handler(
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
          params: { name: DEMO_TOOL, arguments: args },
        }),
      }),
    );
  }

  async function payloadOf(response: Response) {
    const body = await response.json();
    return JSON.parse(body.result.content[0].text);
  }

  it("blocks a denied call before external execution, names the policy, and audits it", async () => {
    database
      .insert(policies)
      .values({
        agentId,
        toolPattern: DEMO_TOOL,
        decisionType: "deny",
        parameters: { reason: "Disabled for QA" },
      })
      .run();

    const payload = await payloadOf(await call(1));

    expect(payload.status).toBe("denied");
    expect(payload.error.code).toBe("policy_denied");
    expect(payload.error.reason).toBe("Disabled for QA");
    expect(payload.policy.ruleMatched).toBe(DEMO_TOOL);
    // No outbound execution for a denied call.
    expect(execute).not.toHaveBeenCalled();

    const record = database.select().from(auditLogs).get();
    expect(record?.outcome).toBe("denied");
    expect(record?.tool).toBe(DEMO_TOOL);
    expect(record?.agentId).toBe(agentId);
  });

  it("allows up to the rate limit, rejects the over-limit call with a reset time, and audits both", async () => {
    database
      .insert(policies)
      .values({
        agentId,
        toolPattern: DEMO_TOOL,
        decisionType: "rate-limit",
        parameters: { limit: 1 },
      })
      .run();

    const allowed = await payloadOf(await call(1));
    expect(allowed.status).toBe("success");

    const rejected = await payloadOf(await call(2));
    expect(rejected.status).toBe("rate_limited");
    expect(rejected.error.code).toBe("rate_limited");
    // Structured error states when the limit resets.
    expect(rejected.error.resetAt).toBe("2026-09-04T00:00:00.000Z");

    // The allowed call reached upstream; the over-limit call did not.
    expect(execute).toHaveBeenCalledTimes(1);

    const outcomes = database
      .select()
      .from(auditLogs)
      .all()
      .map((row) => row.outcome);
    expect(outcomes).toEqual(["success", "rate_limited"]);
  });

  it("creates a pending approval without external execution and audits the attempt", async () => {
    database
      .insert(policies)
      .values({
        agentId,
        toolPattern: DEMO_TOOL,
        decisionType: "require-approval",
        parameters: {},
      })
      .run();

    const payload = await payloadOf(await call(1, { subject: "hi" }));

    expect(payload.status).toBe("pending_approval");
    expect(typeof payload.approvalId).toBe("number");
    // Nothing is dispatched upstream while approval is pending.
    expect(execute).not.toHaveBeenCalled();

    const pending = database.select().from(approvals).get();
    expect(pending?.status).toBe("pending");
    expect(pending?.agentId).toBe(agentId);

    const record = database.select().from(auditLogs).get();
    expect(record?.outcome).toBe("pending");
  });

  it("audits an allowed dispatch that reaches upstream", async () => {
    // Deny by default: reaching upstream needs a rule that says so.
    database
      .insert(policies)
      .values({
        agentId,
        toolPattern: DEMO_TOOL,
        decisionType: "allow",
        parameters: {},
      })
      .run();

    const payload = await payloadOf(await call(1));

    expect(payload.status).toBe("success");
    expect(execute).toHaveBeenCalledTimes(1);

    const record = database.select().from(auditLogs).get();
    expect(record?.outcome).toBe("success");
  });
});

describe("connected-app exposure & governance through the live server", () => {
  const ENCRYPTION_KEY =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const LIVE_KEY = "-live-key";
  const ACCESS_TOKEN = "super-secret-gmail-access-token";

  let directory: string;
  let previousDatabaseUrl: string | undefined;
  let previousEncryptionKey: string | undefined;

  function db(): {
    sqlite: Database.Database;
    database: BetterSQLite3Database<typeof schema>;
  } {
    const sqlite = new Database(process.env.DATABASE_URL!);
    sqlite.pragma("foreign_keys = ON");
    return { sqlite, database: drizzle(sqlite, { schema }) };
  }

  function connectGmail(): void {
    const { sqlite, database } = db();
    database
      .insert(integrations)
      .values({
        type: "gmail",
        encryptedCredentials: encrypt(
          JSON.stringify({
            type: "oauth2",
            accessToken: ACCESS_TOKEN,
            refreshToken: "gmail-refresh-token",
          }),
        ),
        status: "active",
      })
      .run();
    sqlite.close();
  }

  function disconnectGmail(): void {
    const { sqlite, database } = db();
    database
      .update(integrations)
      .set({ status: "disconnected" })
      .where(eq(integrations.type, "gmail"))
      .run();
    sqlite.close();
  }

  function request(method: string, params: Record<string, unknown>, id = 1) {
    return handleMcpRequest(
      new Request("http://warden.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${LIVE_KEY}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      }),
    );
  }

  // Deny by default: a live call only reaches upstream once a rule permits it.
  function allowLiveTool(tool: string): void {
    const { sqlite, database } = db();
    const agentId = database.select().from(agents).get()!.id;
    replacePolicyDocument(database, agentId, {
      rules: [{ tool, decision: "allow" }],
    });
    sqlite.close();
  }

  async function listToolNames(): Promise<string[]> {
    const response = await request("tools/list", {}, 1);
    const body = await response.json();
    return body.result.tools.map((tool: { name: string }) => tool.name);
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "warden--live-"));
    previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = join(directory, "warden.db");
    previousEncryptionKey = process.env.WARDEN_ENCRYPTION_KEY;
    process.env.WARDEN_ENCRYPTION_KEY = ENCRYPTION_KEY;

    const { sqlite, database } = db();
    migrate(database, { migrationsFolder: "./drizzle" });
    const liveAgent = database
      .insert(agents)
      .values({
        apiKeyHash: createHash("sha256").update(LIVE_KEY).digest("hex"),
        name: "QA agent",
        createdAt: new Date("2026-09-03T00:00:00.000Z"),
      })
      .returning({ id: agents.id })
      .get();
    // Granted, so connection status remains the variable under test here.
    for (const app of ["gmail", "google-calendar", "slack"])
      grantApp(database, liveAgent.id, app);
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

  it("lists only connected apps' tools and drops them again on disconnect", async () => {
    connectGmail();

    const connected = await listToolNames();
    expect(connected).toEqual(
      expect.arrayContaining(["gmail_search", "gmail_send"]),
    );
    // Calendar and Slack are in the catalog but not connected: their tools must
    // not be advertised.
    expect(connected.some((name) => name.startsWith("google_calendar_"))).toBe(
      false,
    );
    expect(connected.some((name) => name.startsWith("slack_"))).toBe(false);

    disconnectGmail();

    // A disconnect takes effect on the next list without a restart.
    expect(await listToolNames()).toEqual([]);
  });

  it("keeps the decrypted credential out of the audit record for a dispatched call", async () => {
    connectGmail();
    allowLiveTool("gmail_list_labels");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ labels: [{ id: "INBOX" }] }), {
        status: 200,
      }),
    );

    const response = await request(
      "tools/call",
      { name: "gmail_list_labels", arguments: {} },
      2,
    );
    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);
    expect(payload.status).toBe("success");
    fetchSpy.mockRestore();

    // The token was injected upstream, but must appear nowhere in the audit
    // trail (params, policy context, outcome).
    const { sqlite, database } = db();
    const record = database.select().from(auditLogs).get();
    sqlite.close();
    expect(record).toBeTruthy();
    expect(JSON.stringify(record)).not.toContain(ACCESS_TOKEN);
  });

  it("governs a subsequent MCP call by a policy saved without any restart", async () => {
    connectGmail();

    // Baseline: with no policy the tool is allowed and reaches upstream.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ labels: [] }), { status: 200 }),
      );
    allowLiveTool("gmail_list_labels");
    const before = await request(
      "tools/call",
      { name: "gmail_list_labels", arguments: {} },
      3,
    );
    const beforePayload = JSON.parse(
      (await before.json()).result.content[0].text,
    );
    expect(beforePayload.status).toBe("success");
    fetchSpy.mockRestore();

    // Persist a deny policy the way the editor's save ultimately does.
    const { sqlite, database } = db();
    const agentId = database.select().from(agents).get()!.id;
    replacePolicyDocument(database, agentId, {
      rules: [
        { tool: "gmail_list_labels", decision: "deny", reason: "Locked down" },
      ],
    });
    sqlite.close();

    // The very next call — no restart — is governed by the new policy.
    const denied = vi.spyOn(globalThis, "fetch");
    const after = await request(
      "tools/call",
      { name: "gmail_list_labels", arguments: {} },
      4,
    );
    const afterPayload = JSON.parse(
      (await after.json()).result.content[0].text,
    );
    expect(afterPayload.status).toBe("denied");
    expect(afterPayload.error.reason).toBe("Locked down");
    expect(denied).not.toHaveBeenCalled();
    denied.mockRestore();
  });
});
