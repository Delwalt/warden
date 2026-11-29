import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { WebPushError, type SendResult } from "web-push";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema";
import { createDevice, listActiveDevices, revokeDevice } from "./devices";
import { approvalPushPayload, notifyPendingApproval } from "./notify";
import type { PushTransport } from "./send";
import type { VapidDetails } from "./config";

const VAPID: VapidDetails = {
  subject: "mailto:admin@example.com",
  publicKey: "test-public-key",
  privateKey: "test-private-key",
};

const NOTICE = {
  approvalId: 42,
  agent: "Courier",
  tool: "gmail_send",
  app: "gmail",
};

function ok(): SendResult {
  return { statusCode: 201, body: "", headers: {} };
}

describe("notifyPendingApproval", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
  });

  afterEach(() => sqlite.close());

  function enroll(name: string, endpoint: string) {
    return createDevice(database, {
      name,
      subscription: {
        endpoint,
        keys: { p256dh: `p256dh-${endpoint}`, auth: `auth-${endpoint}` },
      },
    });
  }

  // With two accounts of one app, the lock screen has to say which one.
  it("names the connection the call goes through when it is known", () => {
    const device = enroll("phone", "https://push.example/office");
    expect(
      approvalPushPayload(
        { ...NOTICE, connectionName: "Gmail Office" },
        device,
      ),
    ).toMatchObject({ body: "gmail_send · via Gmail Office" });
  });

  it("names the call and signs each device's approval-scoped resolve urls", () => {
    const device = enroll("phone", "https://push.example/a");
    const payload = approvalPushPayload(NOTICE, device);
    expect(payload).toMatchObject({
      approvalId: 42,
      agent: "Courier",
      tool: "gmail_send",
      app: "gmail",
      // Who is asking and what they want to do, then what it acts on and
      // through which app — the tool id rides in the payload, not on the lock
      // screen, where those two lines have to carry the decision.
      title: "Courier wants to send",
      body: "gmail_send · via Gmail",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: "warden-approval-42",
    });
    for (const action of ["approve", "deny"] as const) {
      const url = new URL(String(payload[`${action}Url`]), "http://warden");
      expect(url.pathname).toBe(`/api/approvals/42/${action}`);
      expect(url.searchParams.get("device")).toBe(String(device.id));
      expect(url.searchParams.get("token")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    }
  });

  it("sends once per active device with that device's subscription and payload", async () => {
    const first = enroll("first", "https://push.example/1");
    const second = enroll("second", "https://push.example/2");
    const transport = vi.fn<PushTransport>().mockResolvedValue(ok());

    await notifyPendingApproval(database, NOTICE, {
      transport,
      vapidDetails: VAPID,
    });

    expect(transport).toHaveBeenCalledTimes(2);
    for (const device of [first, second]) {
      expect(transport).toHaveBeenCalledWith(
        {
          endpoint: device.endpoint,
          keys: { p256dh: device.p256dh, auth: device.auth },
        },
        JSON.stringify(approvalPushPayload(NOTICE, device)),
        { vapidDetails: VAPID },
      );
    }
  });

  it("does not target revoked devices", async () => {
    enroll("active", "https://push.example/active");
    const revoked = enroll("revoked", "https://push.example/revoked");
    revokeDevice(database, revoked.id);

    const transport = vi.fn<PushTransport>().mockResolvedValue(ok());
    await notifyPendingApproval(database, NOTICE, {
      transport,
      vapidDetails: VAPID,
    });

    expect(transport).toHaveBeenCalledTimes(1);
    expect(listActiveDevices(database)).toHaveLength(1);
  });

  it("is best-effort: one device throwing is logged and does not stop the others", async () => {
    const failing = enroll("failing", "https://push.example/fail");
    const healthy = enroll("healthy", "https://push.example/ok");
    const log = vi.fn();
    const transport = vi.fn<PushTransport>(async (subscription) => {
      if (subscription.endpoint === failing.endpoint) throw new Error("boom");
      return ok();
    });

    await expect(
      notifyPendingApproval(database, NOTICE, {
        transport,
        vapidDetails: VAPID,
        log,
      }),
    ).resolves.toBeUndefined();

    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport).toHaveBeenCalledWith(
      {
        endpoint: healthy.endpoint,
        keys: { p256dh: healthy.p256dh, auth: healthy.auth },
      },
      JSON.stringify(approvalPushPayload(NOTICE, healthy)),
      { vapidDetails: VAPID },
    );
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toContain(String(failing.id));
  });

  it("logs a reported (non-throwing) delivery failure", async () => {
    enroll("phone", "https://push.example/z");
    const log = vi.fn();
    const transport = vi
      .fn<PushTransport>()
      .mockRejectedValue(
        new WebPushError("err", 500, {}, "", "https://push.example/z"),
      );

    await notifyPendingApproval(database, NOTICE, {
      transport,
      vapidDetails: VAPID,
      log,
    });

    expect(log).toHaveBeenCalledOnce();
  });
});
