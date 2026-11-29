import { grantApp } from "../grants/repository";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";
import { type SendResult } from "web-push";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { agents, approvals, policies } from "../db/schema";
import * as schema from "../db/schema";
import { gmailFixtureTools } from "@/test-support/gmail-tools";
import { IntegrationRegistry } from "../integrations/registry";
import type { Integration } from "../integrations/types";
import { createPolicyEngine } from "../policy/engine";
import { createDevice } from "../push/devices";
import { notifyPendingApproval } from "../push/notify";
import type { PushTransport } from "../push/send";
import type { VapidDetails } from "../push/config";
import { createMcpRequestHandler } from "./server";

const API_KEY = "qa-agent-key";
const NOW = new Date("2026-08-30T12:00:00.000Z");
const VAPID: VapidDetails = {
  subject: "mailto:admin@example.com",
  publicKey: "public",
  privateKey: "private",
};

function ok(): SendResult {
  return { statusCode: 201, body: "", headers: {} };
}

describe("push on pending approval", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let transport: ReturnType<typeof vi.fn<PushTransport>>;
  let log: Mock<(message: string) => void>;
  let handler: (request: Request) => Promise<Response>;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });

    const agentId = database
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
    database
      .insert(policies)
      .values({
        agentId,
        toolPattern: "gmail_send",
        decisionType: "require-approval",
        parameters: {},
      })
      .run();

    for (const endpoint of ["https://push.example/a", "https://push.example/b"])
      createDevice(database, {
        name: endpoint,
        subscription: { endpoint, keys: { p256dh: "p", auth: "a" } },
      });

    const gmail: Integration = {
      type: "gmail",
      authType: "oauth2",
      getTools: () => gmailFixtureTools,
      execute: async () => ({ ok: true, data: {} }),
      refreshToken: async (credentials) => ({ ok: true, data: credentials }),
    };
    const registry = new IntegrationRegistry();
    registry.register(gmail);

    transport = vi.fn<PushTransport>().mockResolvedValue(ok());
    log = vi.fn();
    handler = createMcpRequestHandler({
      database,
      registry,
      policyEngine: createPolicyEngine(database, { now: () => NOW }),
      decryptCredentials: (value) => value,
      now: () => NOW,
      notifyPendingApproval: (db, notice) =>
        notifyPendingApproval(db, notice, {
          transport,
          vapidDetails: VAPID,
          log,
        }),
    });
  });

  afterEach(() => sqlite.close());

  async function requireApproval(): Promise<number> {
    const response = await handler(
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
          method: "tools/call",
          params: { name: "gmail_send", arguments: { to: "x@example.com" } },
        }),
      }),
    );
    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);
    expect(payload.status).toBe("pending_approval");
    return payload.approvalId as number;
  }

  it("pushes to every active device naming the agent, tool, app, and approval id", async () => {
    const approvalId = await requireApproval();

    expect(transport).toHaveBeenCalledTimes(2);
    const payloads = transport.mock.calls.map(
      (call) => JSON.parse(call[1]) as Record<string, unknown>,
    );
    for (const payload of payloads) {
      expect(payload).toMatchObject({
        approvalId,
        agent: "QA agent",
        tool: "gmail_send",
        app: "gmail",
      });
      expect(payload.approveUrl).toMatch(
        new RegExp(
          `^/api/approvals/${approvalId}/approve\\?device=\\d+&token=[A-Za-z0-9_-]{43}$`,
        ),
      );
      expect(payload.denyUrl).toMatch(
        new RegExp(
          `^/api/approvals/${approvalId}/deny\\?device=\\d+&token=[A-Za-z0-9_-]{43}$`,
        ),
      );
    }
    // The endpoints target the two distinct enrolled devices.
    const endpoints = transport.mock.calls.map((call) => call[0].endpoint);
    expect(new Set(endpoints)).toEqual(
      new Set(["https://push.example/a", "https://push.example/b"]),
    );
  });

  it("still creates the pollable approval when a device's push throws", async () => {
    transport.mockImplementation(async (subscription) => {
      if (subscription.endpoint === "https://push.example/a")
        throw new Error("push service down");
      return ok();
    });

    const approvalId = await requireApproval();

    // Approval creation succeeded and the row is pending (agent can poll it).
    const row = database
      .select({ status: approvals.status })
      .from(approvals)
      .where(eq(approvals.id, approvalId))
      .get();
    expect(row?.status).toBe("pending");
    // The failure was logged and the healthy device still received its push.
    expect(log).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledTimes(2);
    expect(
      transport.mock.calls.some(
        (call) => call[0].endpoint === "https://push.example/b",
      ),
    ).toBe(true);
  });
});
