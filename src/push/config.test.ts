import { describe, expect, it } from "vitest";
import { getVapidDetails, getVapidPublicKey } from "./config";

const complete = {
  WARDEN_VAPID_PUBLIC_KEY: "pub",
  WARDEN_VAPID_PRIVATE_KEY: "priv",
  WARDEN_VAPID_SUBJECT: "mailto:admin@example.com",
};

describe("VAPID config", () => {
  it("returns the public key from the environment", () => {
    expect(getVapidPublicKey(complete)).toBe("pub");
  });

  it("returns null when the public key is unset or empty", () => {
    expect(getVapidPublicKey({})).toBeNull();
    expect(getVapidPublicKey({ WARDEN_VAPID_PUBLIC_KEY: "" })).toBeNull();
  });

  it("assembles full VAPID details when everything is configured", () => {
    expect(getVapidDetails(complete)).toEqual({
      subject: "mailto:admin@example.com",
      publicKey: "pub",
      privateKey: "priv",
    });
  });

  it("names every missing variable when configuration is incomplete", () => {
    expect(() => getVapidDetails({})).toThrow(
      /WARDEN_VAPID_PUBLIC_KEY.*WARDEN_VAPID_PRIVATE_KEY.*WARDEN_VAPID_SUBJECT/,
    );
    expect(() =>
      getVapidDetails({ ...complete, WARDEN_VAPID_PRIVATE_KEY: undefined }),
    ).toThrow(/WARDEN_VAPID_PRIVATE_KEY/);
  });
});
