import { createHmac, timingSafeEqual } from "node:crypto";
import type { ApproverDevice } from "@/db/schema";

const TOKEN_CONTEXT = "warden-approval-device-v1";

// Derived from the subscription's push `auth` secret, so numeric device ids never act as
// bearer credentials and no extra readable device secret is stored.
export function approvalDeviceToken(
  device: ApproverDevice,
  approvalId: number,
): string {
  return createHmac("sha256", device.auth)
    .update(`${TOKEN_CONTEXT}:${device.id}:${approvalId}:${device.endpoint}`)
    .digest("base64url");
}

export function isApprovalDeviceTokenValid(
  device: ApproverDevice,
  approvalId: number,
  token: string | null,
): boolean {
  if (!token || !/^[A-Za-z0-9_-]{43}$/u.test(token)) return false;
  const expected = Buffer.from(approvalDeviceToken(device, approvalId));
  const actual = Buffer.from(token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
