import { afterEach, describe, expect, it } from "vitest";
import { approvalWindowMs, isApprovalExpired } from "./expiry";

const HOUR = 60 * 60 * 1000;

describe("approval window", () => {
  afterEach(() => {
    delete process.env.WARDEN_APPROVAL_WINDOW_HOURS;
  });

  it("is 24 hours unless configured", () => {
    expect(approvalWindowMs()).toBe(24 * HOUR);
    process.env.WARDEN_APPROVAL_WINDOW_HOURS = "nonsense";
    expect(approvalWindowMs()).toBe(24 * HOUR);
  });

  it("follows the setting, within a week", () => {
    process.env.WARDEN_APPROVAL_WINDOW_HOURS = "2";
    const now = new Date();
    expect(isApprovalExpired(new Date(now.getTime() - 3 * HOUR), now)).toBe(
      true,
    );
    process.env.WARDEN_APPROVAL_WINDOW_HOURS = "10000";
    expect(approvalWindowMs()).toBe(7 * 24 * HOUR);
  });
});
