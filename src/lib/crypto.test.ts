import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decrypt, encrypt } from "./crypto";

describe("credential encryption", () => {
  const originalKey = process.env.WARDEN_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.WARDEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  });

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.WARDEN_ENCRYPTION_KEY;
    } else {
      process.env.WARDEN_ENCRYPTION_KEY = originalKey;
    }
  });

  it.each(["", "client secret", "credential: 密碼"])(
    "round-trips %j without exposing it",
    (plaintext) => {
      const encrypted = encrypt(plaintext);

      expect(encrypted).not.toContain(plaintext || "not-applicable");
      expect(decrypt(encrypted)).toBe(plaintext);
    },
  );

  it("uses a fresh initialization vector for every encryption", () => {
    expect(encrypt("same credential")).not.toBe(encrypt("same credential"));
  });

  it("rejects tampering and a different key", () => {
    const encrypted = encrypt("protected");
    const parts = encrypted.split(":");
    parts[3] = `${parts[3]?.slice(0, -2)}AA`;

    expect(() => decrypt(parts.join(":"))).toThrow();

    process.env.WARDEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
    expect(() => decrypt(encrypted)).toThrow();
  });

  it("requires a hexadecimal 256-bit environment key", () => {
    process.env.WARDEN_ENCRYPTION_KEY = "too-short";

    expect(() => encrypt("credential")).toThrow(/32-byte key/);
  });
});
