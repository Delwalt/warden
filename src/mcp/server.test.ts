import { grantApp } from "../grants/repository";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { z } from "zod";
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
  approvals,
  auditLogs,
  integrations,
  policies,
  rateLimitCounters,
} from "../db/schema";
import { createApiKey, deleteApiKey } from "../agents/keys";
import * as schema from "../db/schema";
import { gmailFixtureTools } from "@/test-support/gmail-tools";
import { DefinitionIntegration } from "../integrations/definition";
import { decrypt } from "../lib/crypto";
import { IntegrationRegistry } from "../integrations/registry";
import type { Integration, IntegrationResult } from "../integrations/types";
import { appDefinitionSchema } from "../apps/schema";
import { createPolicyEngine } from "../policy/engine";
import {
  claimApprovalForExecution,
  resolveApproval,
  storeApprovalResult,
} from "../approvals/repository";
import { createMcpRequestHandler } from "./server";

const API_KEY = "warden_test_key";

describe("MCP server", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let agentId: number;
  let executeGmail: Mock<Integration["execute"]>;
  let registry: IntegrationRegistry;
  let request: (
    body: unknown,
    authorization?: string | null,
  ) => Promise<Response>;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    agentId = database
      .insert(agents)
      .values({
        apiKeyHash: createHash("sha256").update(API_KEY).digest("hex"),
        name: "MCP test agent",
        createdAt: new Date(),
      })
      .returning({ id: agents.id })
      .get().id;
    // Exposure is explicit: an agent sees an app's tools only once granted.
    grantApp(database, agentId, "gmail");
    grantApp(database, agentId, "custom");
    grantApp(database, agentId, "slack");

    executeGmail = vi.fn(async (): Promise<IntegrationResult> => ({
      ok: true,
      data: { messages: [{ id: "message-1" }] },
    }));
    const gmailDefinitions = gmailFixtureTools;
    const gmail: Integration = {
      type: "gmail",
      authType: "oauth2",
      getTools: () => gmailDefinitions,
      execute: executeGmail,
      refreshToken: async (credentials) => ({ ok: true, data: credentials }),
    };
    const customParameters = z.object({ value: z.string() });
    const customResult = z.object({ accepted: z.boolean() });
    const custom: Integration = {
      type: "custom",
      authType: "token",
      getTools: () => [
        {
          name: "custom_submit",
          description: "Submit a value.",
          parameters: customParameters,
          returns: customResult,
          inputSchema: z.toJSONSchema(customParameters),
          outputSchema: z.toJSONSchema(customResult),
          annotations: { readOnlyHint: true },
          _meta: { "warden/unattendedSafe": true },
        },
        {
          name: "custom_approve",
          description: "Submit a value after approval.",
          approval: "required",
          parameters: customParameters,
          returns: customResult,
          inputSchema: z.toJSONSchema(customParameters),
          outputSchema: z.toJSONSchema(customResult),
        },
      ],
      execute: async () => ({ ok: true, data: { accepted: true } }),
      refreshToken: async (credentials) => ({ ok: true, data: credentials }),
    };
    registry = new IntegrationRegistry();
    registry.register(gmail);
    registry.register(custom);
    const handler = createMcpRequestHandler({
      database,
      registry,
      policyEngine: createPolicyEngine(database, {
        now: () => new Date("2026-08-30T12:00:00.000Z"),
      }),
      decryptCredentials: (encrypted) => encrypted,
      now: () => new Date("2026-08-30T12:00:00.000Z"),
      approvalWait: { timeoutMs: 30, intervalMs: 5 },
    });

    request = (body, authorization = `Bearer ${API_KEY}`) => {
      const headers: Record<string, string> = {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      };
      if (authorization !== null) headers.authorization = authorization;
      return handler(
        new Request("http://warden.test/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
      );
    };
  });

  afterEach(() => sqlite.close());

  it("initializes and returns the union of registered tools exactly once", async () => {
    const initializeResponse = await request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "warden-test", version: "0.1.0" },
      },
    });
    const toolsResponse = await request({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });

    expect(initializeResponse.status).toBe(200);
    await expect(initializeResponse.json()).resolves.toMatchObject({
      result: { serverInfo: { name: "warden" } },
    });
    const body = await toolsResponse.json();
    const tools = body.result.tools as Array<{
      name: string;
      description: string;
      inputSchema: object;
      annotations?: { readOnlyHint?: boolean };
      _meta?: Record<string, unknown>;
    }>;
    expect(tools.map(({ name }) => name)).toEqual([
      "gmail_search",
      "gmail_read",
      "gmail_draft",
      "gmail_send",
      "gmail_list_labels",
      "custom_submit",
      "custom_approve",
      "warden_wait_for_approval",
    ]);
    expect(new Set(tools.map(({ name }) => name)).size).toBe(tools.length);
    for (const tool of tools) {
      expect(tool.description).not.toBe("");
      expect(tool.inputSchema).toMatchObject({ type: "object" });
      expect(tool).not.toHaveProperty("outputSchema");
    }
    expect(tools.find(({ name }) => name === "custom_submit")).toMatchObject({
      annotations: { readOnlyHint: true },
      _meta: { "warden/unattendedSafe": true },
    });
  });

  it("issues a key that sees nothing until an app is granted, then only that app, and rejects it after deletion", async () => {
    const created = createApiKey(database, "Discovery agent");
    const listFor = async (id: number) => {
      const response = await request(
        { jsonrpc: "2.0", id, method: "tools/list", params: {} },
        `Bearer ${created.plaintext}`,
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      return body.result.tools.map((tool: { name: string }) => tool.name);
    };

    // A newly issued key authenticates but is inert: it has been granted no
    // app, so it discovers no tools at all. Authentication is not authority.
    expect(await listFor(2)).toEqual([]);

    // A grant exposes exactly one app. The other registered integration stays
    // invisible — this is the difference between "refused" and "not offered".
    grantApp(database, created.id, "gmail");
    expect(await listFor(3)).toEqual([
      "gmail_search",
      "gmail_read",
      "gmail_draft",
      "gmail_send",
      "gmail_list_labels",
      "warden_wait_for_approval",
    ]);

    expect(deleteApiKey(database, created.id)).toBe(true);
    const rejected = await request(
      { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} },
      `Bearer ${created.plaintext}`,
    );
    expect(rejected.status).toBe(401);
  });

  it.each([null, "Basic abc", "Bearer", "Bearer wrong-key", "Bearer bad key"])(
    "rejects missing, malformed, or invalid authentication (%s)",
    async (authorization) => {
      const response = await request(
        callTool("gmail_search", {}),
        authorization,
      );

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: -32001, message: "Invalid or missing API key." },
      });
      expect(executeGmail).not.toHaveBeenCalled();
    },
  );

  it("executes an allowed tool once and returns matched policy context", async () => {
    addPolicy("gmail_search", "allow", {});
    const credentials = {
      type: "oauth2" as const,
      refreshToken: "stored-refresh-token",
    };
    database
      .insert(integrations)
      .values({
        type: "gmail",
        encryptedCredentials: JSON.stringify(credentials),
        status: "active",
      })
      .run();
    const args = { query: "is:unread" };

    const payload = await callPayload(
      await request(callTool("gmail_search", args)),
    );

    expect(executeGmail).toHaveBeenCalledOnce();
    expect(executeGmail).toHaveBeenCalledWith(
      "gmail_search",
      args,
      credentials,
    );
    expect(payload).toMatchObject({
      status: "success",
      result: { messages: [{ id: "message-1" }] },
      policy: {
        ruleMatched: "gmail_search",
        limitsRemaining: null,
        resetsAt: null,
      },
    });
    expectAudit("gmail_search", "success", args, "gmail_search");
  });

  it("dispatches a registered Slack definition with its stored OAuth credential", async () => {
    const definition = appDefinitionSchema.parse(
      JSON.parse(await readFile("apps/slack.json", "utf8")),
    );
    const provider = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, channel: "C123", ts: "1.0" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    registry.register(
      new DefinitionIntegration(definition, { fetch: provider }),
    );
    addPolicy("slack_post_message", "allow", {});
    database
      .insert(integrations)
      .values({
        type: "slack",
        encryptedCredentials: JSON.stringify({
          type: "oauth2",
          accessToken: "xoxb-stored-token",
        }),
        status: "active",
      })
      .run();

    await expect(
      callPayload(
        await request(
          callTool("slack_post_message", {
            channel: "C123",
            text: "Hello, Slack",
          }),
        ),
      ),
    ).resolves.toMatchObject({
      status: "success",
      result: { ok: true, channel: "C123", ts: "1.0" },
    });
    expect(provider).toHaveBeenCalledWith(
      new URL("https://slack.com/api/chat.postMessage"),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer xoxb-stored-token",
        }),
        body: JSON.stringify({ channel: "C123", text: "Hello, Slack" }),
      }),
    );
    expectAudit(
      "slack_post_message",
      "success",
      { channel: "C123", text: "Hello, Slack" },
      "slack_post_message",
    );
  });

  it("returns a structured denial without executing the integration", async () => {
    addPolicy("gmail_send", "deny", { reason: "Outbound email disabled" });

    const response = await request(callTool("gmail_send", {}));
    const payload = await callPayload(response);

    expect(payload).toMatchObject({
      status: "denied",
      error: { code: "policy_denied", reason: "Outbound email disabled" },
      policy: { ruleMatched: "gmail_send" },
    });
    expect(executeGmail).not.toHaveBeenCalled();
    expectAudit("gmail_send", "denied", {}, "gmail_send");
  });

  it("returns reset context and does not increment an exhausted rate limit", async () => {
    addPolicy("gmail_search", "rate-limit", { limit: 1 });
    database
      .insert(rateLimitCounters)
      .values({
        agentId,
        tool: "gmail_search",
        date: "2026-08-30",
        count: 1,
      })
      .run();

    const payload = await callPayload(
      await request(callTool("gmail_search", { query: "is:unread" })),
    );

    expect(payload).toMatchObject({
      status: "rate_limited",
      error: { code: "rate_limited", resetAt: "2026-08-31T00:00:00.000Z" },
      policy: { limitsRemaining: 0, resetsAt: "2026-08-31T00:00:00.000Z" },
    });
    expect(database.select().from(rateLimitCounters).get()?.count).toBe(1);
    expect(executeGmail).not.toHaveBeenCalled();
    expectAudit(
      "gmail_search",
      "rate_limited",
      { query: "is:unread" },
      "gmail_search",
    );
  });

  it("persists one pending approval and does not execute the integration", async () => {
    addPolicy("gmail_send", "require-approval", {});
    const args = { to: ["person@example.com"], subject: "Hello", body: "Body" };

    const payload = await callPayload(
      await request(callTool("gmail_send", args)),
    );

    const stored = database.select().from(approvals).all();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      agentId,
      status: "pending",
    });
    expect(typeof stored[0]?.requestDetails).toBe("string");
    expect(stored[0]?.requestDetails).not.toContain("person@example.com");
    expect(
      JSON.parse(decrypt(String(stored[0]?.requestDetails))),
    ).toMatchObject({ tool: "gmail_send", arguments: args });
    expect(payload).toMatchObject({
      status: "pending_approval",
      approvalId: stored[0]?.id,
      policy: { ruleMatched: "gmail_send" },
    });
    expect(executeGmail).not.toHaveBeenCalled();
    expectAudit(
      "gmail_send",
      "pending",
      { ...args, body: "[REDACTED]" },
      "gmail_send",
    );
  });

  it("holds an intrinsically protected tool even under a standing allow rule", async () => {
    addPolicy("custom_*", "allow", {});

    const payload = await callPayload(
      await request(callTool("custom_approve", { value: "merge it" })),
    );

    expect(payload).toMatchObject({
      status: "pending_approval",
      tool: "custom_approve",
      policy: { ruleMatched: "custom_*" },
    });
    expect(database.select().from(approvals).all()).toHaveLength(1);
  });

  describe("collecting a held call", () => {
    const args = { value: "merge it" };

    async function hold(
      callArgs: Record<string, unknown> = args,
    ): Promise<number> {
      const payload = await callPayload(
        await request(callTool("custom_approve", callArgs)),
      );
      expect(payload).toMatchObject({ status: "pending_approval" });
      return payload.approvalId as number;
    }

    function approve(id: number, result: Record<string, unknown>): void {
      expect(claimApprovalForExecution(database, id).status).toBe("claimed");
      storeApprovalResult(database, id, result);
    }

    const waitFor = (approvalId: unknown) =>
      request(callTool("warden_wait_for_approval", { approvalId }));

    beforeEach(() => addPolicy("custom_*", "allow", {}));

    it("tells the agent to wait with warden_wait_for_approval, not to call again", async () => {
      const payload = await callPayload(
        await request(callTool("custom_approve", args)),
      );
      expect(payload.message).toContain(
        `call warden_wait_for_approval with {"approvalId": ${String(payload.approvalId)}}`,
      );
      expect(payload.message).toContain("Do not call custom_approve again");
    });

    it("picks the pending approval back up when the same call is made again", async () => {
      const id = await hold();
      await expect(hold({ value: "merge it" })).resolves.toBe(id);
      expect(database.select().from(approvals).all()).toHaveLength(1);
    });

    it("opens a new approval for different arguments", async () => {
      const id = await hold();
      await expect(hold({ value: "something else" })).resolves.not.toBe(id);
      expect(database.select().from(approvals).all()).toHaveLength(2);
    });

    it("hands an approved result to the same call once, then holds the next one afresh", async () => {
      const id = await hold();
      approve(id, { status: "success", result: { accepted: true } });

      const collected = await callPayload(
        await request(callTool("custom_approve", args)),
      );
      expect(collected).toMatchObject({
        status: "success",
        result: { accepted: true },
        approvalId: id,
      });

      await expect(hold()).resolves.not.toBe(id);
      expect(database.select().from(approvals).all()).toHaveLength(2);
    });

    it("returns the result from warden_wait_for_approval once approved", async () => {
      const id = await hold();
      approve(id, { status: "success", result: { accepted: true } });

      const response = await (await waitFor(id)).json();
      expect(response.result.isError).toBe(false);
      expect(JSON.parse(response.result.content[0].text)).toMatchObject({
        status: "success",
        tool: "custom_approve",
        app: "custom",
        result: { accepted: true },
      });
      expect(
        database.select().from(approvals).get()?.collectedAt,
      ).toBeInstanceOf(Date);
    });

    it("reports a denial through warden_wait_for_approval", async () => {
      const id = await hold();
      resolveApproval(database, id, { status: "denied", reason: "Not now" });

      const response = await (await waitFor(id)).json();
      expect(response.result.isError).toBe(true);
      expect(JSON.parse(response.result.content[0].text)).toMatchObject({
        status: "denied",
        error: { code: "approval_denied", reason: "Not now" },
      });
    });

    it("answers still pending after the wait, and says to wait again", async () => {
      const id = await hold();

      const payload = await callPayload(await waitFor(id));
      expect(payload).toMatchObject({
        status: "pending_approval",
        approvalId: id,
      });
      expect(payload.message).toContain("again to keep waiting");
      expect(database.select().from(approvals).all()).toHaveLength(1);
    });

    it("treats another agent's approval as not found", async () => {
      const otherAgent = database
        .insert(agents)
        .values({ apiKeyHash: "other", name: "Other", createdAt: new Date() })
        .returning({ id: agents.id })
        .get().id;
      const foreign = database
        .insert(approvals)
        .values({
          agentId: otherAgent,
          status: "pending",
          requestDetails: { tool: "custom_approve", arguments: args },
          createdAt: new Date("2026-08-30T11:00:00.000Z"),
        })
        .returning({ id: approvals.id })
        .get().id;

      await expect(callPayload(await waitFor(foreign))).resolves.toMatchObject({
        status: "error",
        error: { code: "approval_not_found" },
      });
    });
  });

  it("redacts sensitive fields before persisting an invocation", async () => {
    addPolicy("custom_submit", "deny", { reason: "Test denial" });
    const args = {
      value: "audit context",
      emailBody: "email body secret",
      nested: { messageContent: "message content secret" },
    };

    await request(callTool("custom_submit", args));

    const serialized = JSON.stringify(database.select().from(auditLogs).get());
    expect(serialized).not.toContain("email body secret");
    expect(serialized).not.toContain("message content secret");
    expectAudit(
      "custom_submit",
      "denied",
      {
        value: "audit context",
        emailBody: "[REDACTED]",
        nested: { messageContent: "[REDACTED]" },
      },
      "custom_submit",
    );
  });

  function addPolicy(
    toolPattern: string,
    decisionType: "allow" | "deny" | "rate-limit" | "require-approval",
    parameters: Record<string, unknown>,
  ): void {
    database
      .insert(policies)
      .values({ agentId, toolPattern, decisionType, parameters })
      .run();
  }

  function expectAudit(
    tool: string,
    outcome: string,
    paramsRedacted: Record<string, unknown>,
    ruleMatched: string | null,
  ): void {
    expect(database.select().from(auditLogs).all()).toEqual([
      expect.objectContaining({
        agentId,
        tool,
        paramsRedacted,
        outcome,
        policyContext: expect.objectContaining({ ruleMatched }),
        timestamp: new Date("2026-08-30T12:00:00.000Z"),
      }),
    ]);
  }
});

function callTool(name: string, args: Record<string, unknown>): object {
  return {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

async function callPayload(
  response: Response,
): Promise<Record<string, unknown>> {
  const body = await response.json();
  return JSON.parse(body.result.content[0].text) as Record<string, unknown>;
}
