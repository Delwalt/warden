import { unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "@/db/client";
import { listActiveDevices } from "@/push/devices";
import {
  DASHBOARD_SESSION_COOKIE,
  clearDashboardSessionsForTests,
  createDashboardSession,
} from "@/auth/dashboard";
import { DELETE } from "./[id]/route";
import { GET, POST } from "./route";

function registerBody(name: string, endpoint: string) {
  return {
    name,
    subscription: {
      endpoint,
      keys: { p256dh: `p256dh-${endpoint}`, auth: `auth-${endpoint}` },
    },
  };
}

describe("approver device dashboard routes", () => {
  let databasePath: string;
  let sessionCookie: string;
  let originalDatabaseUrl: string | undefined;

  beforeEach(() => {
    databasePath = join(tmpdir(), `warden-devices-${randomUUID()}.db`);
    originalDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databasePath;
    const sqlite = new Database(databasePath);
    migrate(drizzle(sqlite), { migrationsFolder: "./drizzle" });
    sqlite.close();

    clearDashboardSessionsForTests();
    sessionCookie = `${DASHBOARD_SESSION_COOKIE}=${createDashboardSession()}`;
  });

  afterEach(() => {
    clearDashboardSessionsForTests();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    unlinkSync(databasePath);
  });

  it("registers, lists, and revokes a device end to end", async () => {
    const created = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify(
          registerBody("Alex's iPhone", "https://push.example/abc"),
        ),
      }),
    );
    expect(created.status).toBe(201);
    const creationBody = (await created.json()) as {
      device: { id: number; name: string; createdAt: string };
    };
    expect(creationBody.device).toMatchObject({ name: "Alex's iPhone" });

    const listed = await GET(
      new Request("https://warden.test/api/devices", {
        headers: { cookie: sessionCookie },
      }),
    );
    const listBody = (await listed.json()) as {
      devices: Array<{ id: number; name: string }>;
    };
    expect(listBody.devices).toEqual([
      expect.objectContaining({
        id: creationBody.device.id,
        name: "Alex's iPhone",
      }),
    ]);

    const revoked = await DELETE(
      new Request(`https://warden.test/api/devices/${creationBody.device.id}`, {
        method: "DELETE",
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: String(creationBody.device.id) }) },
    );
    expect(revoked.status).toBe(204);

    // The row survives, revoked, with a reason — the dashboard revoke list is
    // the compensating control for a lost phone, so it must keep showing it.
    const listedAfterRevoke = await GET(
      new Request("https://warden.test/api/devices", {
        headers: { cookie: sessionCookie },
      }),
    );
    const listAfterRevokeBody = (await listedAfterRevoke.json()) as {
      devices: Array<{ id: number; revoked: boolean; revokedReason: string }>;
    };
    expect(listAfterRevokeBody.devices).toEqual([
      expect.objectContaining({
        id: creationBody.device.id,
        revoked: true,
        revokedReason: "user",
      }),
    ]);

    const { database, close } = openDatabase();
    expect(listActiveDevices(database)).toEqual([]);
    close();
  });

  it("upserts a repeat POST of the same endpoint instead of enrolling a duplicate", async () => {
    const created = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify(
          registerBody("Reconciled phone", "https://push.example/reconcile"),
        ),
      }),
    );
    expect(created.status).toBe(201);
    const { device } = (await created.json()) as { device: { id: number } };

    // The page-side reconcile loop re-POSTs the subscription it already has
    // with no name to offer — this is the call that must not multiply rows.
    const reconciled = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify({
          subscription: {
            endpoint: "https://push.example/reconcile",
            keys: { p256dh: "rotated-p256dh", auth: "rotated-auth" },
          },
        }),
      }),
    );
    expect(reconciled.status).toBe(200);
    const reconciledBody = (await reconciled.json()) as {
      device: { id: number; p256dh?: string; auth?: string; endpoint?: string };
    };
    expect(reconciledBody.device.id).toBe(device.id);
    expect(reconciledBody.device.p256dh).toBeUndefined();
    expect(reconciledBody.device.auth).toBeUndefined();
    expect(reconciledBody.device.endpoint).toBeUndefined();

    const { database, close } = openDatabase();
    expect(listActiveDevices(database)).toHaveLength(1);
    close();
  });

  it("refuses to resurrect a revoked device through the same upsert", async () => {
    const created = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify(
          registerBody("Lost phone", "https://push.example/lost"),
        ),
      }),
    );
    const { device } = (await created.json()) as { device: { id: number } };

    await DELETE(
      new Request(`https://warden.test/api/devices/${device.id}`, {
        method: "DELETE",
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: String(device.id) }) },
    );

    const replay = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify({
          subscription: {
            endpoint: "https://push.example/lost",
            keys: { p256dh: "p", auth: "a" },
          },
        }),
      }),
    );
    expect(replay.status).toBe(409);

    const { database, close } = openDatabase();
    expect(listActiveDevices(database)).toEqual([]);
    close();
  });

  it("re-enrols a revoked device when somebody deliberately enables it again", async () => {
    const created = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify(
          registerBody("Found phone", "https://push.example/found"),
        ),
      }),
    );
    const { device } = (await created.json()) as { device: { id: number } };

    await DELETE(
      new Request(`https://warden.test/api/devices/${device.id}`, {
        method: "DELETE",
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: String(device.id) }) },
    );

    // A revoked phone keeps its endpoint, so the deliberate act of enrolling
    // it again arrives on the very subscription the server just refused. The
    // name is what separates it from the console's background reconcile.
    const again = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify(
          registerBody("Found phone", "https://push.example/found"),
        ),
      }),
    );
    expect(again.status).toBe(200);

    const { database, close } = openDatabase();
    // The same row came back rather than a second one being enrolled.
    expect(listActiveDevices(database)).toMatchObject([
      { id: device.id, revoked: false, revokedAt: null, revokedReason: null },
    ]);
    close();
  });

  it("rejects registration without a subscription or a name", async () => {
    const missingSubscription = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "No subscription" }),
      }),
    );
    expect(missingSubscription.status).toBe(400);

    const missingName = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          subscription: {
            endpoint: "https://push.example/no-name",
            keys: { p256dh: "p", auth: "a" },
          },
        }),
      }),
    );
    expect(missingName.status).toBe(400);

    const { database, close } = openDatabase();
    expect(listActiveDevices(database)).toEqual([]);
    close();
  });

  it("returns 404 revoking an already-revoked or unknown device", async () => {
    const created = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify(registerBody("Once", "https://push.example/once")),
      }),
    );
    const { device } = (await created.json()) as {
      device: { id: number };
    };

    const firstRevoke = await DELETE(
      new Request(`https://warden.test/api/devices/${device.id}`, {
        method: "DELETE",
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: String(device.id) }) },
    );
    expect(firstRevoke.status).toBe(204);

    const secondRevoke = await DELETE(
      new Request(`https://warden.test/api/devices/${device.id}`, {
        method: "DELETE",
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: String(device.id) }) },
    );
    expect(secondRevoke.status).toBe(404);

    const unknownId = await DELETE(
      new Request("https://warden.test/api/devices/999999", {
        method: "DELETE",
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: "999999" }) },
    );
    expect(unknownId.status).toBe(404);
  });

  it("requires dashboard authentication for every route", async () => {
    const listed = await GET(new Request("https://warden.test/api/devices"));
    expect(listed.status).toBe(401);

    const registered = await POST(
      new Request("https://warden.test/api/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          registerBody("Unauthed", "https://push.example/x"),
        ),
      }),
    );
    expect(registered.status).toBe(401);

    const revoked = await DELETE(
      new Request("https://warden.test/api/devices/1", { method: "DELETE" }),
      { params: Promise.resolve({ id: "1" }) },
    );
    expect(revoked.status).toBe(401);
  });
});
