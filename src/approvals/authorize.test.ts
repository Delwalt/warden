import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import {
  clearDashboardSessionsForTests,
  createDashboardSession,
  DASHBOARD_SESSION_COOKIE,
} from "@/auth/dashboard";
import { createDevice, revokeDevice } from "@/push/devices";
import { authorizeResolve } from "./authorize";
import { approvalDeviceToken } from "./device-token";

const APPROVAL_ID = 1;

function resolveRequest(query = "", cookie?: string): Request {
  return new Request(`http://warden/api/approvals/1/approve${query}`, {
    method: "POST",
    headers: cookie ? { cookie } : {},
  });
}

function enrolledDevice(
  database: BetterSQLite3Database<typeof schema>,
): number {
  return createDevice(database, {
    name: "Alex's iPhone",
    subscription: {
      endpoint: "https://push.example/abc",
      keys: { p256dh: "p256dh", auth: "auth" },
    },
  }).id;
}

describe("authorizeResolve", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;

  beforeEach(() => {
    clearDashboardSessionsForTests();
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
  });

  afterEach(() => {
    sqlite.close();
    clearDashboardSessionsForTests();
  });

  it("allows an active enrolled device with an approval-scoped token", () => {
    const id = enrolledDevice(database);
    const device = schema.approverDeviceRowSchema.parse(
      database.select().from(schema.approverDevices).get(),
    );
    const query = new URLSearchParams({
      device: String(id),
      token: approvalDeviceToken(device, APPROVAL_ID),
    });
    expect(
      authorizeResolve(database, resolveRequest(`?${query}`), APPROVAL_ID),
    ).toEqual({ ok: true });
  });

  it("rejects a device id without its signed token", () => {
    const id = enrolledDevice(database);
    expect(
      authorizeResolve(database, resolveRequest(`?device=${id}`), APPROVAL_ID),
    ).toMatchObject({ ok: false, status: 403 });
  });

  it("rejects a revoked device with 403", () => {
    const id = enrolledDevice(database);
    revokeDevice(database, id);
    expect(
      authorizeResolve(database, resolveRequest(`?device=${id}`), APPROVAL_ID),
    ).toEqual({
      ok: false,
      status: 403,
      error: expect.any(String),
    });
  });

  it("rejects an unknown or non-numeric device id with 403", () => {
    expect(
      authorizeResolve(database, resolveRequest("?device=9999"), APPROVAL_ID),
    ).toMatchObject({ ok: false, status: 403 });
    expect(
      authorizeResolve(
        database,
        resolveRequest("?device=not-a-number"),
        APPROVAL_ID,
      ),
    ).toMatchObject({ ok: false, status: 403 });
  });

  it("ignores a session and enforces the device when ?device is present", () => {
    // A revoked phone must not resolve even if it also replays a cookie: the
    // device param is the acting identity and stands on its own.
    const id = enrolledDevice(database);
    revokeDevice(database, id);
    const token = createDashboardSession();
    const request = resolveRequest(
      `?device=${id}`,
      `${DASHBOARD_SESSION_COOKIE}=${token}`,
    );
    expect(authorizeResolve(database, request, APPROVAL_ID)).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("allows a valid dashboard session when no device is named", () => {
    const token = createDashboardSession();
    const request = resolveRequest("", `${DASHBOARD_SESSION_COOKIE}=${token}`);
    expect(authorizeResolve(database, request, APPROVAL_ID)).toEqual({
      ok: true,
    });
  });

  it("rejects a request with neither device nor session with 401", () => {
    expect(
      authorizeResolve(database, resolveRequest(), APPROVAL_ID),
    ).toMatchObject({
      ok: false,
      status: 401,
    });
  });
});
