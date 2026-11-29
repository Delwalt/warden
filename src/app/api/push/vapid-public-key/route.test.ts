import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

describe("GET /api/push/vapid-public-key", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns the public key from the environment when configured", async () => {
    vi.stubEnv("WARDEN_VAPID_PUBLIC_KEY", "pub-from-env");

    const response = GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      publicKey: "pub-from-env",
    });
  });

  it("answers 503 not-configured (never a fabricated key) when unset", async () => {
    vi.stubEnv("WARDEN_VAPID_PUBLIC_KEY", "");

    const response = GET();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "Web push is not configured.",
    });
  });
});
