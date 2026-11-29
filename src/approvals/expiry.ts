// Nobody should approve a 3 a.m. "send email" they have no memory of requesting. Checked against
// createdAt: no expiry column, no sweeper, no cron job quietly dying in a corner.
const DEFAULT_HOURS = 24;
const MAX_HOURS = 24 * 7;

export function approvalWindowMs(): number {
  const hours = Number(process.env.WARDEN_APPROVAL_WINDOW_HOURS);
  const bounded =
    Number.isFinite(hours) && hours > 0
      ? Math.min(hours, MAX_HOURS)
      : DEFAULT_HOURS;
  return Math.max(bounded * 60 * 60 * 1000, 60 * 1000);
}

export function approvalExpiresAt(createdAt: Date): Date {
  return new Date(createdAt.getTime() + approvalWindowMs());
}

export function isApprovalExpired(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() >= approvalWindowMs();
}
