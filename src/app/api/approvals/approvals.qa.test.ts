import { grantApp } from "@/grants/repository";
import { replacePolicyDocument } from "@/policy/repository";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agents, approvals, approverDevices } from "@/db/schema";
import * as schema from "@/db/schema";
import {
  clearDashboardSessionsForTests,
  createDashboardSession,
  DASHBOARD_SESSION_COOKIE,
} from "@/auth/dashboard";
import { POST as approve } from "./[id]/approve/route";
import { POST as deny } from "./[id]/deny/route";
import { GET as status } from "./[id]/status/route";
import { GET as list } from "./route";
import { approvalDeviceToken } from "@/approvals/device-token";

const originalDatabaseUrl = process.env.DATABASE_URL;

describe("approval API", () => {
  let directory: string;
  let databasePath: string;
  let pendingIds: number[];
  let pendingCreatedAt: Date[];
  let sessionCookie: string;
  let agentApiKey: string;
  let otherAgentApiKey: string;
  // A real Approve/Deny always arrives from either the dashboard (session
  // cookie) or a notification tap (?device=<active id>); these helpers present
  // that identity so the tests exercise the authorized path rather than the
  // unauthenticated one a browser never uses.
  let activeDeviceId: number;
  let revokedDeviceId: number;
  let activeDeviceToken: (approvalId: number) => string;

  function approveRequest(query = ""): Request {
    return new Request(`http://warden/approve${query}`, {
      method: "POST",
      headers: { cookie: sessionCookie },
    });
  }

  function denyRequest(query = "", body?: string): Request {
    return new Request(`http://warden/deny${query}`, {
      method: "POST",
      headers: { cookie: sessionCookie },
      ...(body === undefined ? {} : { body }),
    });
  }

  function statusRequest(query = "", apiKey = agentApiKey): Request {
    const headers: Record<string, string> = {};
    if (apiKey) {
      headers["authorization"] = `Bearer ${apiKey}`;
    }
    return new Request(`http://warden/status${query}`, {
      method: "GET",
      headers,
    });
  }

  beforeEach(() => {
    clearDashboardSessionsForTests();
    sessionCookie = `${DASHBOARD_SESSION_COOKIE}=${createDashboardSession()}`;
    directory = mkdtempSync(join(tmpdir(), "warden-approvals-"));
    databasePath = join(directory, "test.db");
    process.env.DATABASE_URL = databasePath;

    agentApiKey = "wdn_test-agent-key-32-bytes-0000000000000000";
    otherAgentApiKey = "wdn_other-agent-key-32-bytes-0000000000000000";

    const sqlite = new Database(databasePath);
    const database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    const enrolled = database
      .insert(approverDevices)
      .values([
        {
          name: "Active phone",
          endpoint: "https://push.example/active",
          p256dh: "p256dh-active",
          auth: "auth-active",
          createdAt: new Date("2026-08-30T13:00:00.000Z"),
          revoked: false,
        },
        {
          name: "Lost phone",
          endpoint: "https://push.example/lost",
          p256dh: "p256dh-lost",
          auth: "auth-lost",
          createdAt: new Date("2026-08-30T13:01:00.000Z"),
          revoked: true,
          revokedAt: new Date("2026-08-30T13:30:00.000Z"),
        },
      ])
      .returning({ id: approverDevices.id })
      .all();
    activeDeviceId = enrolled[0].id;
    revokedDeviceId = enrolled[1].id;
    const activeDevice = schema.approverDeviceRowSchema.parse(
      database.select().from(approverDevices).get(),
    );
    activeDeviceToken = (approvalId) =>
      approvalDeviceToken(activeDevice, approvalId);

    const agents_list = database
      .insert(agents)
      .values([
        {
          name: "Courier",
          apiKeyHash: createHash("sha256").update(agentApiKey).digest("hex"),
          createdAt: new Date("2026-08-30T14:00:00.000Z"),
        },
        {
          name: "Other Agent",
          apiKeyHash: createHash("sha256")
            .update(otherAgentApiKey)
            .digest("hex"),
          createdAt: new Date("2026-08-30T14:00:00.000Z"),
        },
      ])
      .returning({ id: agents.id })
      .all();
    const agentId = agents_list[0].id;
    const otherAgentId = agents_list[1].id;
    // Exposure and permission are now explicit: an approval only executes if
    // the app is still granted and a rule still permits the tool.
    for (const id of [agentId, otherAgentId]) {
      grantApp(database, id, "gmail");
      replacePolicyDocument(database, id, {
        rules: [{ tool: "gmail_*", decision: "require-approval" }],
      });
    }

    // Pending approvals must be recent: the approve route refuses anything past
    // the expiry window, so fixtures frozen in the past would be unanswerable
    // before a test could answer them. Offsets preserve their relative order.
    // Whole seconds: drizzle's timestamp mode stores seconds, so a fixture
    // carrying milliseconds would not round-trip to the same ISO string.
    const minutesAgo = (minutes: number) =>
      new Date(Math.floor(Date.now() / 1000) * 1000 - minutes * 60_000);
    pendingCreatedAt = [13, 12, 11, 10].map(minutesAgo);

    pendingIds = database
      .insert(approvals)
      .values([
        {
          agentId,
          status: "pending",
          requestDetails: {
            tool: "gmail_send",
            arguments: {
              to: "finance@example.com",
              body: "Sensitive quarterly numbers",
            },
          },
          createdAt: pendingCreatedAt[0],
        },
        {
          agentId,
          status: "pending",
          requestDetails: {
            tool: "gmail_search",
            arguments: { query: "from:legal" },
          },
          createdAt: pendingCreatedAt[1],
        },
        {
          agentId,
          status: "pending",
          requestDetails: {
            tool: "gmail_send",
            arguments: { to: "ops@example.com" },
          },
          createdAt: pendingCreatedAt[2],
        },
        {
          agentId: otherAgentId,
          status: "pending",
          requestDetails: {
            tool: "gmail_send",
            arguments: { to: "other@example.com" },
          },
          createdAt: pendingCreatedAt[3],
        },
      ])
      .returning({ id: approvals.id })
      .all()
      .map(({ id }) => id);
    sqlite.close();
  });

  afterEach(() => {
    clearDashboardSessionsForTests();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    rmSync(directory, { recursive: true, force: true });
  });

  it("lists pending requests with agent, tool, timestamp, and full parameters", async () => {
    const response = list(
      new Request("http://warden/api/approvals", {
        headers: { cookie: sessionCookie },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      pending: expect.arrayContaining([
        expect.objectContaining({
          agentName: "Courier",
          tool: "gmail_send",
          parameters: {
            to: "finance@example.com",
            body: "Sensitive quarterly numbers",
          },
          status: "pending",
          createdAt: pendingCreatedAt[0].toISOString(),
        }),
      ]),
      history: [],
    });
  });

  it("moves an unanswered approval past its window out of the queue", async () => {
    const sqlite = new Database(databasePath);
    const database = drizzle(sqlite, { schema });
    const [stale] = database
      .insert(approvals)
      .values({
        agentId: database.select().from(agents).get()!.id,
        status: "pending",
        requestDetails: { tool: "gmail_send", arguments: {} },
        createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      })
      .returning({ id: approvals.id })
      .all();
    sqlite.close();

    const response = list(
      new Request("http://warden/api/approvals", {
        headers: { cookie: sessionCookie },
      }),
    );
    const body = (await response.json()) as {
      pending: { id: number }[];
      history: { id: number; status: string }[];
    };

    expect(body.pending.map(({ id }) => id)).not.toContain(stale.id);
    expect(body.history).toContainEqual(
      expect.objectContaining({ id: stale.id, status: "expired" }),
    );
  });

  it("does not expose the approval queue without a dashboard session", () => {
    const response = list(new Request("http://warden/api/approvals"));
    expect(response.status).toBe(401);
  });

  it("returns 401 with no Authorization header", async () => {
    const id = pendingIds[0];
    const context = { params: Promise.resolve({ id: String(id) }) };

    const response = await status(statusRequest("", ""), context);
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body).toEqual({ error: "Authentication is required." });
  });

  it("returns 401 with invalid Bearer token", async () => {
    const id = pendingIds[0];
    const context = { params: Promise.resolve({ id: String(id) }) };

    const response = await status(statusRequest("", "invalid-key"), context);
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body).toEqual({ error: "Invalid API key." });
  });

  it("answers another agent's approval exactly as it answers one that does not exist", async () => {
    const otherAgentApprovalId = pendingIds[3];
    const context = {
      params: Promise.resolve({ id: String(otherAgentApprovalId) }),
    };

    const response = await status(statusRequest(), context);
    // Indistinguishable on purpose: a different status or body here let any
    // valid key walk the id range and learn which approvals exist.
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body).toEqual({ error: "Approval not found." });
  });

  it("returns 404 for invalid approval ID", async () => {
    const context = { params: Promise.resolve({ id: String(999999) }) };

    const response = await status(statusRequest(), context);
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body).toEqual({ error: "Approval not found." });
  });

  it("approves once, moves the record to history, and persists its status", async () => {
    const id = pendingIds[0];
    const context = { params: Promise.resolve({ id: String(id) }) };

    await expect(
      (await status(statusRequest(), context)).json(),
    ).resolves.toEqual({ status: "pending" });
    // approving now executes the held call, so the poll additionally
    // carries the stored result the agent collects. These approvals name apps
    // with no connected integration, so execution reports unknown_tool — the
    // approval is still consumed and its outcome is what the agent gets, and
    // the answer carries that failure so the console can say the call did not
    // land rather than claiming it did.
    await expect(
      (await approve(approveRequest(), context)).json(),
    ).resolves.toEqual({ status: "approved", failure: "Unknown tool." });
    await expect(
      (await status(statusRequest(), context)).json(),
    ).resolves.toMatchObject({ status: "approved" });

    const lists = await list(
      new Request("http://warden/api/approvals", {
        headers: { cookie: sessionCookie },
      }),
    ).json();
    expect(lists).toMatchObject({
      pending: expect.not.arrayContaining([expect.objectContaining({ id })]),
      history: expect.arrayContaining([
        expect.objectContaining({ id, status: "approved" }),
      ]),
    });
    expect((await status(statusRequest(), context)).status).toBe(200);
  });

  it("denies with a reason and returns it from later status polls", async () => {
    const id = pendingIds[1];
    const context = { params: Promise.resolve({ id: String(id) }) };
    const response = await deny(
      denyRequest("", JSON.stringify({ reason: "Scope is too broad" })),
      context,
    );

    await expect(response.json()).resolves.toEqual({
      status: "denied",
      reason: "Scope is too broad",
    });
    await expect(
      (await status(statusRequest(), context)).json(),
    ).resolves.toEqual({
      status: "denied",
      reason: "Scope is too broad",
    });
    await expect(
      list(
        new Request("http://warden/api/approvals", {
          headers: { cookie: sessionCookie },
        }),
      ).json(),
    ).resolves.toMatchObject({
      history: expect.arrayContaining([
        expect.objectContaining({
          id,
          status: "denied",
          reason: "Scope is too broad",
        }),
      ]),
    });
  });

  it.each([
    ["an empty body", undefined],
    ["an empty reason", JSON.stringify({ reason: "" })],
  ])("denies with %s and omits the reason field", async (_label, body) => {
    const id = pendingIds[2];
    const context = { params: Promise.resolve({ id: String(id) }) };
    const response = await deny(denyRequest("", body), context);

    await expect(response.json()).resolves.toEqual({ status: "denied" });
    await expect(
      (await status(statusRequest(), context)).json(),
    ).resolves.toEqual({ status: "denied" });
  });

  it("rejects invalid ids, invalid bodies, and repeated decisions", async () => {
    const invalidContext = { params: Promise.resolve({ id: "not-a-number" }) };
    expect((await status(statusRequest(), invalidContext)).status).toBe(400);

    const context = { params: Promise.resolve({ id: String(pendingIds[0]) }) };
    expect(
      (await deny(denyRequest("", JSON.stringify({ reason: 42 })), context))
        .status,
    ).toBe(400);
    expect((await approve(approveRequest(), context)).status).toBe(200);
    expect((await approve(approveRequest(), context)).status).toBe(409);
  });

  // device-scoped resolution. Only an active enrolled device (the
  // notification tap, ?device=<id>) or a signed-in dashboard session may
  // resolve; a revoked/unknown device or no identity at all is refused and
  // leaves the approval untouched, and an active client can still resolve after.
  it("resolves from an active enrolled device via ?device", async () => {
    const id = pendingIds[0];
    const context = { params: Promise.resolve({ id: String(id) }) };
    const token = activeDeviceToken(id);
    const response = await approve(
      new Request(
        `http://warden/approve?device=${activeDeviceId}&token=${token}`,
        {
          method: "POST",
        },
      ),
      context,
    );

    expect(response.status).toBe(200);
    await expect(
      (await status(statusRequest(), context)).json(),
    ).resolves.toMatchObject({ status: "approved" });
  });

  it("denies from an active enrolled device via ?device and the poll sees it blocked", async () => {
    const id = pendingIds[1];
    const context = { params: Promise.resolve({ id: String(id) }) };
    const token = activeDeviceToken(id);
    const response = await deny(
      new Request(
        `http://warden/deny?device=${activeDeviceId}&token=${token}`,
        {
          method: "POST",
        },
      ),
      context,
    );

    expect(response.status).toBe(200);
    await expect(
      (await status(statusRequest(), context)).json(),
    ).resolves.toEqual({ status: "denied" });
  });

  it.each([
    ["a revoked device", () => `?device=${revokedDeviceId}`, 403],
    ["an unknown device", () => "?device=999999", 403],
    ["no identity at all", () => "", 401],
  ])(
    "refuses a resolve from %s and leaves the approval pending",
    async (_label, query, expectedStatus) => {
      const id = pendingIds[0];
      const context = { params: Promise.resolve({ id: String(id) }) };

      const rejected = await approve(
        new Request(`http://warden/approve${query()}`, { method: "POST" }),
        context,
      );
      expect(rejected.status).toBe(expectedStatus);
      await expect(
        (await status(statusRequest(), context)).json(),
      ).resolves.toEqual({ status: "pending" });

      // An active client can still resolve afterwards — the rejection changed
      // nothing.
      expect((await approve(approveRequest(), context)).status).toBe(200);
      await expect(
        (await status(statusRequest(), context)).json(),
      ).resolves.toMatchObject({ status: "approved" });
    },
  );

  it("refuses a deny from a revoked device and leaves the approval pending", async () => {
    const id = pendingIds[1];
    const context = { params: Promise.resolve({ id: String(id) }) };

    const rejected = await deny(
      new Request(`http://warden/deny?device=${revokedDeviceId}`, {
        method: "POST",
      }),
      context,
    );
    expect(rejected.status).toBe(403);
    await expect(
      (await status(statusRequest(), context)).json(),
    ).resolves.toEqual({ status: "pending" });
  });
});
