import webpush, {
  WebPushError,
  type PushSubscription,
  type RequestOptions,
  type SendResult,
} from "web-push";
import type { ApproverDevice } from "@/db/schema";
import type { openDatabase } from "@/db/client";
import { getVapidDetails, type VapidDetails } from "./config";
import { recordDeliveryOutcome, revokeDevice } from "./devices";

type PushDatabase = ReturnType<typeof openDatabase>["database"];

export type PushTransport = (
  subscription: PushSubscription,
  payload: string,
  options: RequestOptions,
) => Promise<SendResult>;

export interface SendPushOptions {
  transport?: PushTransport;
  vapidDetails?: VapidDetails;
}

export type SendPushResult =
  | { status: "sent" }
  | { status: "expired" }
  | { status: "failed"; statusCode?: number; error: string };

// RFC 8030: a client MUST stop sending to a subscription the push service reports gone.
const EXPIRED_STATUS_CODES = new Set([404, 410]);

function subscriptionFor(device: ApproverDevice): PushSubscription {
  return {
    endpoint: device.endpoint,
    keys: { p256dh: device.p256dh, auth: device.auth },
  };
}

/** Expired subscriptions are absorbed, so a fan-out is never interrupted by one dead endpoint. */
export async function sendPush(
  database: PushDatabase,
  device: ApproverDevice,
  payload: Record<string, unknown>,
  options: SendPushOptions = {},
): Promise<SendPushResult> {
  const transport = options.transport ?? webpush.sendNotification;
  const vapidDetails = options.vapidDetails ?? getVapidDetails();

  try {
    await transport(subscriptionFor(device), JSON.stringify(payload), {
      vapidDetails,
    });
    recordDeliveryOutcome(database, device.id, "accepted");
    return { status: "sent" };
  } catch (error) {
    // Stamp every failure shape: a broker with no outbound route throws a plain network
    // error, and the Devices screen must still see that the phone went unreachable.
    recordDeliveryOutcome(database, device.id, "failure");
    if (error instanceof WebPushError) {
      if (EXPIRED_STATUS_CODES.has(error.statusCode)) {
        revokeDevice(database, device.id, "expired-subscription");
        return { status: "expired" };
      }
      return {
        status: "failed",
        statusCode: error.statusCode,
        error: error.message,
      };
    }
    throw error;
  }
}
