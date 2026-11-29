import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { WebPushError, type SendResult } from "web-push";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema";
import { createDevice, getDevice, listActiveDevices } from "./devices";
import { sendPush, type PushTransport } from "./send";
import type { VapidDetails } from "./config";

const VAPID: VapidDetails = {
  subject: "mailto:admin@example.com",
  publicKey: "test-public-key",
  privateKey: "test-private-key",
};

function ok(): SendResult {
  return { statusCode: 201, body: "", headers: {} };
}

function webPushError(statusCode: number): WebPushError {
  return new WebPushError("gone", statusCode, {}, "", "https://push.example/x");
}

describe("sendPush", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
  });

  afterEach(() => sqlite.close());

  function device() {
    return createDevice(database, {
      name: "phone",
      subscription: {
        endpoint: "https://push.example/x",
        keys: { p256dh: "p256dh", auth: "auth" },
      },
    });
  }

  it("invokes the transport once with the subscription and JSON payload", async () => {
    const target = device();
    const transport = vi.fn<PushTransport>().mockResolvedValue(ok());
    const result = await sendPush(
      database,
      target,
      { title: "Approve?", id: 7 },
      { transport, vapidDetails: VAPID },
    );

    expect(result).toEqual({ status: "sent" });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(
      {
        endpoint: "https://push.example/x",
        keys: { p256dh: "p256dh", auth: "auth" },
      },
      JSON.stringify({ title: "Approve?", id: 7 }),
      { vapidDetails: VAPID },
    );
    // The device stays usable on a successful send, and its health is stamped.
    expect(listActiveDevices(database)).toHaveLength(1);
    expect(getDevice(database, target.id)?.lastAcceptedAt).toBeInstanceOf(Date);
  });

  it.each([410, 404])(
    "revokes the device without throwing when the push service returns %i",
    async (statusCode) => {
      const target = device();
      const transport = vi
        .fn<PushTransport>()
        .mockRejectedValue(webPushError(statusCode));

      const result = await sendPush(
        database,
        target,
        { hello: "world" },
        { transport, vapidDetails: VAPID },
      );

      expect(result).toEqual({ status: "expired" });
      // A later list-active must exclude the retired device.
      expect(listActiveDevices(database)).toHaveLength(0);
      const revoked = getDevice(database, target.id);
      // Distinct from a dashboard revoke: send.ts concluded this on its own.
      expect(revoked?.revokedReason).toBe("expired-subscription");
      expect(revoked?.lastFailureAt).toBeInstanceOf(Date);
    },
  );

  it("reports other push failures as failed and leaves the device usable", async () => {
    const target = device();
    const transport = vi
      .fn<PushTransport>()
      .mockRejectedValue(webPushError(500));

    const result = await sendPush(
      database,
      target,
      {},
      { transport, vapidDetails: VAPID },
    );

    expect(result).toMatchObject({ status: "failed", statusCode: 500 });
    expect(listActiveDevices(database)).toHaveLength(1);
    expect(getDevice(database, target.id)?.lastFailureAt).toBeInstanceOf(Date);
  });

  it("rethrows unexpected (non-web-push) errors, but marks the device unreachable first", async () => {
    // The private-network case: no outbound route to the push service throws a plain
    // network error, not an HTTP one. It still has to reach the Devices screen
    // — a broker that cannot send is exactly what that screen is for.
    const transport = vi
      .fn<PushTransport>()
      .mockRejectedValue(new Error("boom"));
    const target = device();

    await expect(
      sendPush(database, target, {}, { transport, vapidDetails: VAPID }),
    ).rejects.toThrow("boom");

    const row = getDevice(database, target.id);
    expect(row?.lastFailureAt).toBeInstanceOf(Date);
    expect(row?.lastAcceptedAt).toBeNull();
    expect(row?.revoked).toBe(false);
  });
});
