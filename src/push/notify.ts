import { summarizeCall } from "@/approvals/summary";
import { approvalDeviceToken } from "@/approvals/device-token";
import { approvalNotificationTag } from "./tag";
import type { ApproverDevice } from "@/db/schema";
import type { openDatabase } from "@/db/client";
import { listActiveDevices } from "./devices";
import { sendPush, type SendPushOptions } from "./send";

type PushDatabase = ReturnType<typeof openDatabase>["database"];

export interface PendingApprovalNotice {
  approvalId: number;
  agent: string;
  tool: string;
  app: string;
  /** With two accounts of one app, this says which one is about to act. */
  connectionName?: string;
  params?: Record<string, unknown>;
}

export interface NotifyOptions extends SendPushOptions {
  log?: (message: string) => void;
}

function appLabel(app: string): string {
  const words = app.replace(/[-_]/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The service worker POSTs approveUrl/denyUrl verbatim, so the URL is the only channel that
 * carries the acting device's identity for the revoked-device check.
 */
export function approvalPushPayload(
  notice: PendingApprovalNotice,
  device: ApproverDevice,
): Record<string, unknown> {
  const base = `/api/approvals/${notice.approvalId}`;
  const deviceQuery = new URLSearchParams({
    device: String(device.id),
    token: approvalDeviceToken(device, notice.approvalId),
  });
  const { action, target } = summarizeCall(notice.tool, notice.params ?? {});
  return {
    approvalId: notice.approvalId,
    agent: notice.agent,
    tool: notice.tool,
    app: notice.app,
    // A lock screen gives two lines: spend them on the question, not on identifiers.
    title: `${notice.agent} wants to ${action.toLowerCase()}`,
    body: `${target ?? notice.tool} · via ${
      notice.connectionName ?? appLabel(notice.app)
    }`,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    // A re-send replaces rather than stacks.
    tag: approvalNotificationTag(notice.approvalId),
    approveUrl: `${base}/approve?${deviceQuery}`,
    denyUrl: `${base}/deny?${deviceQuery}`,
  };
}

/** Best-effort: one device failing must not abort the fan-out or the approval that triggered it. */
export async function notifyPendingApproval(
  database: PushDatabase,
  notice: PendingApprovalNotice,
  options: NotifyOptions = {},
): Promise<void> {
  const { log = (message) => console.error(message), ...sendOptions } = options;

  for (const device of listActiveDevices(database)) {
    try {
      const result = await sendPush(
        database,
        device,
        approvalPushPayload(notice, device),
        sendOptions,
      );
      if (result.status === "failed") {
        log(
          `Approval ${notice.approvalId}: push to device ${device.id} failed (${result.error}).`,
        );
      }
    } catch (error) {
      log(
        `Approval ${notice.approvalId}: push to device ${device.id} threw (${String(error)}).`,
      );
    }
  }
}
