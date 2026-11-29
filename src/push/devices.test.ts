import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import {
  createDevice,
  findDeviceByEndpoint,
  getDevice,
  listActiveDevices,
  listDevices,
  recordDeliveryOutcome,
  revokeDevice,
  updateDeviceSubscription,
  type CreateDeviceInput,
} from "./devices";

function input(name: string, endpoint: string): CreateDeviceInput {
  return {
    name,
    subscription: {
      endpoint,
      keys: { p256dh: `p256dh-${endpoint}`, auth: `auth-${endpoint}` },
    },
  };
}

describe("approver device repository", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
  });

  afterEach(() => sqlite.close());

  it("persists all fields on create and fetches them by id", () => {
    const created = createDevice(
      database,
      input("Alex's iPhone", "https://push.example/abc"),
    );

    expect(created).toMatchObject({
      name: "Alex's iPhone",
      endpoint: "https://push.example/abc",
      p256dh: "p256dh-https://push.example/abc",
      auth: "auth-https://push.example/abc",
      revoked: false,
      revokedAt: null,
    });
    expect(created.id).toBeGreaterThan(0);
    expect(created.createdAt).toBeInstanceOf(Date);

    expect(getDevice(database, created.id)).toEqual(created);
  });

  it("returns null from get-by-id for an unknown device", () => {
    expect(getDevice(database, 9999)).toBeNull();
  });

  it("lists only active devices and keeps the revoked one fetchable", () => {
    const keep = createDevice(
      database,
      input("Keep", "https://push.example/1"),
    );
    const revoke = createDevice(
      database,
      input("Revoke", "https://push.example/2"),
    );

    expect(revokeDevice(database, revoke.id)).toBe(true);

    const active = listActiveDevices(database);
    expect(active.map((device) => device.id)).toEqual([keep.id]);

    const revoked = getDevice(database, revoke.id);
    expect(revoked?.revoked).toBe(true);
    expect(revoked?.revokedAt).toBeInstanceOf(Date);
  });

  it("revokes idempotently: a second revoke reports nothing to do", () => {
    const device = createDevice(
      database,
      input("Once", "https://push.example/3"),
    );

    expect(revokeDevice(database, device.id)).toBe(true);
    expect(revokeDevice(database, device.id)).toBe(false);
    expect(revokeDevice(database, 4242)).toBe(false);
  });

  it("defaults the revoke reason to 'user' and records whatever reason it is given", () => {
    const manual = createDevice(
      database,
      input("Manual", "https://push.example/manual"),
    );
    const expired = createDevice(
      database,
      input("Expired", "https://push.example/expired"),
    );

    revokeDevice(database, manual.id);
    revokeDevice(database, expired.id, "expired-subscription");

    expect(getDevice(database, manual.id)?.revokedReason).toBe("user");
    expect(getDevice(database, expired.id)?.revokedReason).toBe(
      "expired-subscription",
    );
  });

  it("finds a device by its current endpoint, active or revoked", () => {
    const device = createDevice(
      database,
      input("Findable", "https://push.example/findable"),
    );

    expect(
      findDeviceByEndpoint(database, "https://push.example/findable"),
    ).toEqual(device);
    expect(
      findDeviceByEndpoint(database, "https://push.example/missing"),
    ).toBeNull();

    revokeDevice(database, device.id);
    expect(
      findDeviceByEndpoint(database, "https://push.example/findable")?.revoked,
    ).toBe(true);
  });

  it("updates a device's subscription in place without touching its revoked state", () => {
    const device = createDevice(
      database,
      input("Rotates", "https://push.example/old"),
    );

    const updated = updateDeviceSubscription(database, device.id, {
      endpoint: "https://push.example/new",
      keys: { p256dh: "new-p256dh", auth: "new-auth" },
    });

    expect(updated).toMatchObject({
      id: device.id,
      name: "Rotates",
      endpoint: "https://push.example/new",
      p256dh: "new-p256dh",
      auth: "new-auth",
      revoked: false,
    });
  });

  it("updates the name too when a fresher one is offered", () => {
    const device = createDevice(
      database,
      input("Old name", "https://push.example/renamed"),
    );

    const updated = updateDeviceSubscription(
      database,
      device.id,
      {
        endpoint: "https://push.example/renamed",
        keys: {
          p256dh: "p256dh-https://push.example/renamed",
          auth: "auth-https://push.example/renamed",
        },
      },
      "New name",
    );

    expect(updated.name).toBe("New name");
  });

  it("lists every device, active and revoked, unlike listActiveDevices", () => {
    const active = createDevice(
      database,
      input("Active", "https://push.example/active-list"),
    );
    const revoked = createDevice(
      database,
      input("Revoked", "https://push.example/revoked-list"),
    );
    revokeDevice(database, revoked.id);

    expect(listDevices(database).map((device) => device.id)).toEqual([
      revoked.id,
      active.id,
    ]);
    expect(listActiveDevices(database).map((device) => device.id)).toEqual([
      active.id,
    ]);
  });

  it("stamps last-accepted and last-failure timestamps independently", () => {
    const device = createDevice(
      database,
      input("Health", "https://push.example/health"),
    );

    recordDeliveryOutcome(database, device.id, "accepted", new Date(1000));
    expect(getDevice(database, device.id)?.lastAcceptedAt).toEqual(
      new Date(1000),
    );
    expect(getDevice(database, device.id)?.lastFailureAt).toBeNull();

    recordDeliveryOutcome(database, device.id, "failure", new Date(2000));
    expect(getDevice(database, device.id)?.lastFailureAt).toEqual(
      new Date(2000),
    );
    // The earlier acceptance is not clobbered by a later, unrelated failure.
    expect(getDevice(database, device.id)?.lastAcceptedAt).toEqual(
      new Date(1000),
    );
  });
});
