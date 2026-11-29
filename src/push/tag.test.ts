import { describe, expect, it } from "vitest";
import { APPROVAL_NOTIFICATION_TAG, approvalNotificationTag } from "./tag";

describe("approval notification tags", () => {
  it("matches exactly what the builder produces", () => {
    for (const id of [1, 7, 44, 1203]) {
      expect(APPROVAL_NOTIFICATION_TAG.test(approvalNotificationTag(id))).toBe(
        true,
      );
    }
  });

  it("does not match the receipt a notification action leaves behind", () => {
    // `${tag}-result` is a different notification with a different lifetime.
    // Closing it as if it were the held call is how a decision confirmation
    // vanishes before anyone reads it.
    expect(
      APPROVAL_NOTIFICATION_TAG.test(`${approvalNotificationTag(44)}-result`),
    ).toBe(false);
    expect(APPROVAL_NOTIFICATION_TAG.test("warden-approval-")).toBe(false);
    expect(APPROVAL_NOTIFICATION_TAG.test("warden-approval-x")).toBe(false);
    expect(APPROVAL_NOTIFICATION_TAG.test("x-warden-approval-1")).toBe(false);
  });
});
