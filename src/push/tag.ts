// Its own module because the console is client code and notify.ts pulls in web-push.
export function approvalNotificationTag(approvalId: number): string {
  return `warden-approval-${approvalId}`;
}

// Anchored, not a prefix test: a notification-button decision leaves a `<tag>-result` receipt.
export const APPROVAL_NOTIFICATION_TAG = /^warden-approval-\d+$/u;
