import { approvalWindowMs } from "@/approvals/expiry";
import { replacePolicyDocument } from "@/policy/repository";
import { grantApp, revokeApp } from "@/grants/repository";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agents, approvals, auditLogs, integrations } from "@/db/schema";
import * as schema from "@/db/schema";
import { encrypt } from "@/lib/crypto";
import {
  clearDashboardSessionsForTests,
  createDashboardSession,
  DASHBOARD_SESSION_COOKIE,
} from "@/auth/dashboard";
import { POST as approve } from "./[id]/approve/route";
import { POST as deny } from "./[id]/deny/route";
import { GET as status } from "./[id]/status/route";

// Approving a held call runs it with the reviewed arguments, exactly once, and
// stores the result for the agent to collect by id.

const ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ACCESS_TOKEN = "gmail-access-token-for-approval-exec";
const AGENT_KEY = "wdn_approval-agent-key-32-bytes-00000000000000";

describe("execute-on-approve", () => {
  let directory: string;
  let databasePath: string;
  let previousDatabaseUrl: string | undefined;
  let previousEncryptionKey: string | undefined;
  let sessionCookie: string;
  let agentId: number;

  function db() {
    const sqlite = new Database(databasePath);
    sqlite.pragma("foreign_keys = ON");
    return { sqlite, database: drizzle(sqlite, { schema }) };
  }

  function approveRequest(): Request {
    // No body, no query args: the approve request carries nothing that could
    // supply or override the tool arguments — that is the invariant.
    return new Request("http://warden/approve", {
      method: "POST",
      headers: { cookie: sessionCookie },
    });
  }

  function denyRequest(): Request {
    return new Request("http://warden/deny", {
      method: "POST",
      headers: { cookie: sessionCookie },
    });
  }

  function statusRequest(): Request {
    return new Request("http://warden/status", {
      method: "GET",
      headers: { authorization: `Bearer ${AGENT_KEY}` },
    });
  }

  function seedApproval(requestDetails: Record<string, unknown>): number {
    const { sqlite, database } = db();
    const id = database
      .insert(approvals)
      .values({
        agentId,
        status: "pending",
        requestDetails,
        // A pending approval must be recent: the approve route refuses
        // anything past the expiry window, so a fixture frozen in the past
        // would be unanswerable before the test could answer it.
        createdAt: new Date(),
      })
      .returning({ id: approvals.id })
      .get().id;
    sqlite.close();
    return id;
  }

  beforeEach(() => {
    clearDashboardSessionsForTests();
    sessionCookie = `${DASHBOARD_SESSION_COOKIE}=${createDashboardSession()}`;
    directory = mkdtempSync(join(tmpdir(), "warden-approval-"));
    databasePath = join(directory, "test.db");
    previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databasePath;
    previousEncryptionKey = process.env.WARDEN_ENCRYPTION_KEY;
    process.env.WARDEN_ENCRYPTION_KEY = ENCRYPTION_KEY;

    const { sqlite, database } = db();
    migrate(database, { migrationsFolder: "./drizzle" });
    agentId = database
      .insert(agents)
      .values({
        name: "Courier",
        apiKeyHash: createHash("sha256").update(AGENT_KEY).digest("hex"),
        createdAt: new Date("2026-09-05T09:00:00.000Z"),
      })
      .returning({ id: agents.id })
      .get().id;
    // Exposure is explicit: an agent sees an app's tools only once granted.
    grantApp(database, agentId, "gmail");
    // ...and a rule that still permits it at approval time: deny-by-default
    // means an approval for an unruled tool is refused rather than executed.
    replacePolicyDocument(database, agentId, {
      rules: [{ tool: "gmail_*", decision: "require-approval" }],
    });
    database
      .insert(integrations)
      .values({
        type: "gmail",
        encryptedCredentials: encrypt(
          JSON.stringify({
            type: "oauth2",
            accessToken: ACCESS_TOKEN,
            refreshToken: "gmail-refresh",
          }),
        ),
        status: "active",
      })
      .run();
    sqlite.close();
  });

  afterEach(() => {
    clearDashboardSessionsForTests();
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousEncryptionKey === undefined)
      delete process.env.WARDEN_ENCRYPTION_KEY;
    else process.env.WARDEN_ENCRYPTION_KEY = previousEncryptionKey;
    rmSync(directory, { recursive: true, force: true });
  });

  it("executes the reviewed call once and stores the result the agent collects", async () => {
    const id = seedApproval({
      tool: "gmail_search",
      arguments: { query: "from:ceo secret" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ messages: [{ id: "m1" }] }), {
        status: 200,
      }),
    );

    const approved = await approve(approveRequest(), context);
    expect(approved.status).toBe(200);

    // Executed exactly once, with the reviewed arguments — the query the human
    // saw is what reached Gmail, byte for byte.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const requestedUrl = new URL(String(fetchSpy.mock.calls[0]![0]));
    expect(requestedUrl.searchParams.get("q")).toBe("from:ceo secret");
    fetchSpy.mockRestore();

    // The agent collects the stored result by id from the poll endpoint,
    // without re-calling the tool.
    const collected = await (await status(statusRequest(), context)).json();
    expect(collected).toEqual({
      status: "approved",
      result: { status: "success", result: { messages: [{ id: "m1" }] } },
    });
  });

  it("refuses a second approve via the consumed marker and never re-executes", async () => {
    const id = seedApproval({
      tool: "gmail_search",
      arguments: { query: "from:ceo secret" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ messages: [{ id: "first" }] }), {
        status: 200,
      }),
    );

    expect((await approve(approveRequest(), context)).status).toBe(200);
    const first = await (await status(statusRequest(), context)).json();

    // A replayed approve is refused and does not reach the tool a second time.
    const second = await approve(approveRequest(), context);
    expect(second.status).toBe(409);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();

    // The stored result from the single execution is unchanged.
    const after = await (await status(statusRequest(), context)).json();
    expect(after).toEqual(first);
  });

  it("records that the tool ran without logging argument or result content", async () => {
    const id = seedApproval({
      tool: "gmail_send",
      arguments: { raw: "c2VjcmV0LWVtYWlsLWJvZHk=" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ id: "sent-1" }), { status: 200 }),
      );
    await approve(approveRequest(), context);
    fetchSpy.mockRestore();

    const { sqlite, database } = db();
    const record = database
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.agentId, agentId))
      .get();
    sqlite.close();

    expect(record?.tool).toBe("gmail_send");
    expect(record?.outcome).toBe("success");
    // Neither the argument body nor the provider result appears in the trail.
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain("c2VjcmV0LWVtYWlsLWJvZHk=");
    expect(serialized).not.toContain("sent-1");
  });

  it("stores a deny outcome the agent collects, with no execution", async () => {
    const id = seedApproval({
      tool: "gmail_search",
      arguments: { query: "from:legal" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const denied = await deny(denyRequest(), context);
    expect(denied.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const collected = await (await status(statusRequest(), context)).json();
    expect(collected).toEqual({ status: "denied" });
  });
  // Permission can be withdrawn while a call waits; a tap must not resurrect it.

  it("refuses a held call whose app was revoked from the agent before the tap", async () => {
    const id = seedApproval({
      tool: "gmail_search",
      arguments: { query: "from:ceo" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    const { sqlite, database } = db();
    revokeApp(database, agentId, "gmail");
    sqlite.close();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await approve(approveRequest(), context);

    expect(response.status).toBe(409);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    // Resolved as denied rather than left pending: it can never succeed now,
    // so leaving it answerable would only offer a button that fails.
    const collected = await (await status(statusRequest(), context)).json();
    expect(collected.status).toBe("denied");
    expect(String(collected.reason)).toContain("no longer granted");
  });

  it("refuses a held call whose policy no longer permits the tool", async () => {
    const id = seedApproval({
      tool: "gmail_search",
      arguments: { query: "from:ceo" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    const { sqlite, database } = db();
    replacePolicyDocument(database, agentId, {
      rules: [
        { tool: "gmail_search", decision: "deny", reason: "Changed my mind" },
      ],
    });
    sqlite.close();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await approve(approveRequest(), context);

    expect(response.status).toBe(409);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const collected = await (await status(statusRequest(), context)).json();
    expect(collected.status).toBe("denied");
    expect(String(collected.reason)).toContain("no longer permits");
  });

  it("refuses a held call that has passed its expiry window", async () => {
    const id = seedApproval({
      tool: "gmail_search",
      arguments: { query: "from:ceo" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    // Age the request past the window. A write tapped absent-mindedly a week
    // later should not run.
    const { sqlite, database } = db();
    database
      .update(approvals)
      .set({ createdAt: new Date(Date.now() - approvalWindowMs() - 1000) })
      .where(eq(approvals.id, id))
      .run();
    sqlite.close();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await approve(approveRequest(), context);

    expect(response.status).toBe(410);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const collected = await (await status(statusRequest(), context)).json();
    expect(collected.status).toBe("denied");
    expect(String(collected.reason)).toContain("expired");
  });
});
