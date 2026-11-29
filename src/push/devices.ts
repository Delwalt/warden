import { and, desc, eq } from "drizzle-orm";
import {
  approverDevices,
  type ApproverDevice,
  type deviceRevokeReasons,
} from "@/db/schema";
import type { openDatabase } from "@/db/client";
import type { DeviceIdentity } from "./device-identity";

export type DeviceRevokeReason = (typeof deviceRevokeReasons)[number];

type PushDatabase = ReturnType<typeof openDatabase>["database"];

export interface DeviceSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface CreateDeviceInput {
  name: string;
  subscription: DeviceSubscription;
  identity?: DeviceIdentity;
}

/** Only what was detected: the background reconcile must not blank a model enrolment found. */
function identityFields(identity: DeviceIdentity | undefined) {
  if (!identity) return {};
  return {
    ...(identity.kind ? { kind: identity.kind } : {}),
    ...(identity.platform ? { platform: identity.platform } : {}),
    ...(identity.model ? { model: identity.model } : {}),
  };
}

export function createDevice(
  database: PushDatabase,
  input: CreateDeviceInput,
  createdAt = new Date(),
): ApproverDevice {
  return database
    .insert(approverDevices)
    .values({
      name: input.name,
      endpoint: input.subscription.endpoint,
      p256dh: input.subscription.keys.p256dh,
      auth: input.subscription.keys.auth,
      createdAt,
      revoked: false,
      ...identityFields(input.identity),
    })
    .returning()
    .get();
}

/** The push fan-out list; revoked rows survive for the dashboard but never receive a push. */
export function listActiveDevices(database: PushDatabase): ApproverDevice[] {
  return database
    .select()
    .from(approverDevices)
    .where(eq(approverDevices.revoked, false))
    .orderBy(desc(approverDevices.createdAt), desc(approverDevices.id))
    .all();
}

export function listDevices(database: PushDatabase): ApproverDevice[] {
  return database
    .select()
    .from(approverDevices)
    .orderBy(desc(approverDevices.createdAt), desc(approverDevices.id))
    .all();
}

/** The browser knows its subscription's endpoint, not any Warden-assigned id. */
export function findDeviceByEndpoint(
  database: PushDatabase,
  endpoint: string,
): ApproverDevice | null {
  return (
    database
      .select()
      .from(approverDevices)
      .where(eq(approverDevices.endpoint, endpoint))
      .get() ?? null
  );
}

export function updateDeviceSubscription(
  database: PushDatabase,
  id: number,
  subscription: DeviceSubscription,
  name?: string,
  identity?: DeviceIdentity,
): ApproverDevice {
  return database
    .update(approverDevices)
    .set({
      endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      ...(name ? { name } : {}),
      ...identityFields(identity),
    })
    .where(eq(approverDevices.id, id))
    .returning()
    .get();
}

/**
 * Only a deliberate re-enrolment reaches this: a revoked phone keeps its permission and
 * endpoint, so the automatic reconcile would otherwise re-enrol it on the next console open.
 */
export function reactivateDevice(
  database: PushDatabase,
  id: number,
  subscription: DeviceSubscription,
  name: string,
  identity?: DeviceIdentity,
): ApproverDevice {
  return database
    .update(approverDevices)
    .set({
      name,
      ...identityFields(identity),
      endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      revoked: false,
      revokedAt: null,
      revokedReason: null,
      lastFailureAt: null,
    })
    .where(eq(approverDevices.id, id))
    .returning()
    .get();
}

/** "Enrolled" alone does not mean "reachable". */
export function recordDeliveryOutcome(
  database: PushDatabase,
  id: number,
  outcome: "accepted" | "failure",
  at = new Date(),
): void {
  database
    .update(approverDevices)
    .set(
      outcome === "accepted" ? { lastAcceptedAt: at } : { lastFailureAt: at },
    )
    .where(eq(approverDevices.id, id))
    .run();
}

export function getDevice(
  database: PushDatabase,
  id: number,
): ApproverDevice | null {
  return (
    database
      .select()
      .from(approverDevices)
      .where(eq(approverDevices.id, id))
      .get() ?? null
  );
}

/** Returns false for an unknown or already-revoked device, so "nothing to do" is not a throw. */
export function revokeDevice(
  database: PushDatabase,
  id: number,
  reason: DeviceRevokeReason = "user",
  revokedAt = new Date(),
): boolean {
  return (
    database
      .update(approverDevices)
      .set({ revoked: true, revokedAt, revokedReason: reason })
      .where(
        and(eq(approverDevices.id, id), eq(approverDevices.revoked, false)),
      )
      .run().changes > 0
  );
}
