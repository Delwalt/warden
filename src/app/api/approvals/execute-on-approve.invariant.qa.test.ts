import { replacePolicyDocument } from "@/policy/repository";
import { grantApp } from "@/grants/repository";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agents, approvals, integrations } from "@/db/schema";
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

// QA-Verify: independent AC-derived coverage for the two scenario
// aspects the dev suite leaves implicit — (1) the reviewed-args invariant holds
// even when the approve request itself tries to smuggle different arguments, and
// (2) a denial *with a reason* is the outcome the agent collects by id.

const ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ACCESS_TOKEN = "gmail-access-token-invariant";
const AGENT_KEY = "wdn_approval-invariant-key-32-bytes-000000000000";

describe("invariant + deny-reason collection", () => {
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
    directory = mkdtempSync(join(tmpdir(), "warden-approval-inv-"));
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

  it("ignores tool/arguments smuggled in the approve request body — reviewed args run", async () => {
    const id = seedApproval({
      tool: "gmail_search",
      arguments: { query: "from:ceo reviewed" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ messages: [{ id: "m1" }] }), {
        status: 200,
      }),
    );

    // The approve request tries to substitute a different tool AND different
    // arguments. There is no code path that reads them: the claim returns the
    // captured requestDetails call and that is what executes.
    const tampered = new Request("http://warden/approve", {
      method: "POST",
      headers: { cookie: sessionCookie, "content-type": "application/json" },
      body: JSON.stringify({
        tool: "gmail_send",
        arguments: { query: "from:attacker injected" },
      }),
    });

    const approved = await approve(tampered, context);
    expect(approved.status).toBe(200);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const requestedUrl = new URL(String(fetchSpy.mock.calls[0]![0]));
    // The reviewed query reached Gmail; the injected one did not, and the
    // search endpoint (not send) was hit.
    expect(requestedUrl.pathname).toContain("/messages");
    expect(requestedUrl.searchParams.get("q")).toBe("from:ceo reviewed");
    expect(String(fetchSpy.mock.calls[0]![0])).not.toContain("injected");
    fetchSpy.mockRestore();

    const collected = await (await status(statusRequest(), context)).json();
    expect(collected).toEqual({
      status: "approved",
      result: { status: "success", result: { messages: [{ id: "m1" }] } },
    });
  });

  it("stores a deny reason the agent collects by id, with no execution or new approval", async () => {
    const id = seedApproval({
      tool: "gmail_search",
      arguments: { query: "from:legal" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const denyReq = new Request("http://warden/deny", {
      method: "POST",
      headers: { cookie: sessionCookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "Not authorised for legal mailbox" }),
    });
    const denied = await deny(denyReq, context);
    expect(denied.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const collected = await (await status(statusRequest(), context)).json();
    expect(collected).toEqual({
      status: "denied",
      reason: "Not authorised for legal mailbox",
    });

    // No new pending approval was minted by the deny+collect flow.
    const { sqlite, database } = db();
    const rows = database.select().from(approvals).all();
    sqlite.close();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("denied");
  });

  it("a denied approval cannot then be approved/executed", async () => {
    const id = seedApproval({
      tool: "gmail_search",
      arguments: { query: "from:legal" },
    });
    const context = { params: Promise.resolve({ id: String(id) }) };

    const denyReq = new Request("http://warden/deny", {
      method: "POST",
      headers: { cookie: sessionCookie },
    });
    expect((await deny(denyReq, context)).status).toBe(200);

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const approveReq = new Request("http://warden/approve", {
      method: "POST",
      headers: { cookie: sessionCookie },
    });
    const approved = await approve(approveReq, context);
    expect(approved.status).toBe(409);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const collected = await (await status(statusRequest(), context)).json();
    expect(collected).toEqual({ status: "denied" });
  });
});
