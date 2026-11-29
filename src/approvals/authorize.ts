import { isDashboardRequestAuthenticated } from "@/auth/dashboard";
import { getDevice } from "@/push/devices";
import type { openDatabase } from "@/db/client";
import { isApprovalDeviceTokenValid } from "./device-token";

type ResolveDatabase = ReturnType<typeof openDatabase>["database"];

export type ResolveAuthorization =
  | { ok: true }
  | { ok: false; status: 401 | 403; error: string };

/** A named device must stand alone: revoking a lost phone has to stop it even if a cookie rides along. */
export function authorizeResolve(
  database: ResolveDatabase,
  request: Request,
  approvalId: number,
): ResolveAuthorization {
  const searchParams = new URL(request.url).searchParams;
  const deviceParam = searchParams.get("device");

  if (deviceParam !== null) {
    const id = Number(deviceParam);
    const device =
      Number.isSafeInteger(id) && id >= 1 ? getDevice(database, id) : null;
    if (
      !device ||
      device.revoked ||
      !isApprovalDeviceTokenValid(device, approvalId, searchParams.get("token"))
    ) {
      return {
        ok: false,
        status: 403,
        error: "This device is not permitted to resolve approvals.",
      };
    }
    return { ok: true };
  }

  if (isDashboardRequestAuthenticated(request)) {
    return { ok: true };
  }

  return { ok: false, status: 401, error: "Authentication is required." };
}
