import { createHmac, timingSafeEqual } from "node:crypto";
import { signingKey } from "@/lib/crypto";
import type { ApproverDevice } from "@/db/schema";

const TOKEN_CONTEXT = "warden-approval-device-v2";

// Keyed on a server secret (WARDEN_ENCRYPTION_KEY), not on device.auth: the
// subscription secret is stored readable in the database, so keying the token on
// it alone would let a database leak forge approvals. The device's auth secret
// and endpoint stay in the signed message, so the token is still bound to one
// device, but forging it now needs the key too.
export function approvalDeviceToken(
  device: ApproverDevice,
  approvalId: number,
): string {
  return createHmac("sha256", signingKey(TOKEN_CONTEXT))
    .update(`${device.id}:${approvalId}:${device.endpoint}:${device.auth}`)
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
