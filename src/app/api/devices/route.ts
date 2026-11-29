import { isDashboardRequestAuthenticated } from "@/auth/dashboard";
import { openDatabase } from "@/db/client";
import {
  createDevice,
  findDeviceByEndpoint,
  listDevices,
  reactivateDevice,
  updateDeviceSubscription,
} from "@/push/devices";
import type { ApproverDevice } from "@/db/schema";
import { detectDevice, type DeviceHints } from "@/push/device-identity";

function unauthorized(): Response {
  return Response.json(
    { error: "Dashboard authentication required." },
    { status: 401 },
  );
}

function publicDevice(device: ApproverDevice) {
  const {
    id,
    name,
    createdAt,
    revoked,
    revokedAt,
    revokedReason,
    lastAcceptedAt,
    lastFailureAt,
    kind,
    platform,
    model,
  } = device;
  return {
    id,
    name,
    createdAt,
    revoked,
    revokedAt,
    revokedReason,
    lastAcceptedAt,
    lastFailureAt,
    kind,
    platform,
    model,
  };
}

export function GET(request: Request): Response {
  if (!isDashboardRequestAuthenticated(request)) return unauthorized();

  const { database, close } = openDatabase();
  try {
    // Revoked rows too: the revoke list is the compensating control for a lost phone.
    return Response.json({ devices: listDevices(database).map(publicDevice) });
  } finally {
    close();
  }
}

function subscriptionFrom(body: Record<string, unknown>) {
  const subscription = body.subscription;
  if (typeof subscription !== "object" || subscription === null) return null;
  const { endpoint, keys } = subscription as Record<string, unknown>;
  if (typeof endpoint !== "string" || endpoint.length === 0) return null;
  if (typeof keys !== "object" || keys === null) return null;
  const { p256dh, auth } = keys as Record<string, unknown>;
  if (typeof p256dh !== "string" || p256dh.length === 0) return null;
  if (typeof auth !== "string" || auth.length === 0) return null;
  return { endpoint, keys: { p256dh, auth } };
}

export async function POST(request: Request): Promise<Response> {
  if (!isDashboardRequestAuthenticated(request)) return unauthorized();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Expected a JSON request body." },
      { status: 400 },
    );
  }
  if (typeof body !== "object" || body === null) {
    return Response.json(
      { error: "Expected a JSON request body." },
      { status: 400 },
    );
  }

  // Name is optional so reconcile re-POSTs of a known endpoint stay idempotent.
  const { name: rawName } = body as Record<string, unknown>;
  if (rawName !== undefined && typeof rawName !== "string") {
    return Response.json(
      { error: "Device name must be a string." },
      { status: 400 },
    );
  }
  const name = typeof rawName === "string" ? rawName.trim() : undefined;
  if (name !== undefined && (name.length === 0 || name.length > 100)) {
    return Response.json(
      { error: "Device name must be between 1 and 100 characters." },
      { status: 400 },
    );
  }

  const subscription = subscriptionFrom(body as Record<string, unknown>);
  if (!subscription) {
    return Response.json(
      { error: "A push subscription (endpoint and keys) is required." },
      { status: 400 },
    );
  }

  const rawHints = (body as Record<string, unknown>).hints;
  const identity = detectDevice(
    request.headers,
    typeof rawHints === "object" && rawHints !== null
      ? (rawHints as DeviceHints)
      : {},
  );

  const { database, close } = openDatabase();
  try {
    // Keyed on endpoint: the browser knows its endpoint but never a Warden-assigned id.
    const existing = findDeviceByEndpoint(database, subscription.endpoint);
    if (existing) {
      // A revoked row stays revoked unless the POST is named: reconcile never
      // sends a name, so only a deliberate re-enrolment can bring it back.
      if (existing.revoked) {
        if (name === undefined) {
          return Response.json(
            {
              error:
                "This device was revoked. Enable approvals again on the device itself to re-enrol it.",
            },
            { status: 409 },
          );
        }
        return Response.json(
          {
            device: publicDevice(
              reactivateDevice(
                database,
                existing.id,
                subscription,
                name,
                identity,
              ),
            ),
          },
          { status: 200 },
        );
      }
      const device = updateDeviceSubscription(
        database,
        existing.id,
        subscription,
        name,
        identity,
      );
      return Response.json({ device: publicDevice(device) }, { status: 200 });
    }

    if (name === undefined) {
      return Response.json(
        { error: "Device name must be between 1 and 100 characters." },
        { status: 400 },
      );
    }
    const device = createDevice(database, { name, subscription, identity });
    return Response.json({ device: publicDevice(device) }, { status: 201 });
  } finally {
    close();
  }
}
