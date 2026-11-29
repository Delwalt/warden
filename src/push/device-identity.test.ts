import { describe, expect, it } from "vitest";
import { describeDevice, detectDevice } from "./device-identity";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
// Chrome's reduced User-Agent: no model, a fixed "Android 10; K".
const ANDROID_CHROME_REDUCED =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36";
const ANDROID_TABLET =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";
const MAC_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const WINDOWS_EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0";

function headers(values: Record<string, string>): Headers {
  return new Headers(values);
}

describe("detectDevice", () => {
  it("reads a Pixel from Chromium's client hints and the page's model hint", () => {
    expect(
      detectDevice(
        headers({
          "user-agent": ANDROID_CHROME_REDUCED,
          "sec-ch-ua-platform": '"Android"',
          "sec-ch-ua-mobile": "?1",
        }),
        { model: "Pixel 8", touchPoints: 5 },
      ),
    ).toEqual({ kind: "phone", platform: "Android", model: "Pixel 8" });
  });

  it("does not take Android's frozen 'K' for a model", () => {
    expect(
      detectDevice(headers({ "user-agent": ANDROID_CHROME_REDUCED }), {
        model: "K",
      }).model,
    ).toBeNull();
  });

  it("tells an Android tablet from a phone", () => {
    expect(
      detectDevice(
        headers({ "user-agent": ANDROID_TABLET, "sec-ch-ua-mobile": "?0" }),
      ).kind,
    ).toBe("tablet");
    expect(detectDevice(headers({ "user-agent": ANDROID_TABLET })).kind).toBe(
      "tablet",
    );
  });

  it("knows an iPhone, without a model it cannot see", () => {
    expect(detectDevice(headers({ "user-agent": IPHONE_SAFARI }))).toEqual({
      kind: "phone",
      platform: "iOS",
      model: "iPhone",
    });
  });

  it("knows iPadOS by its touchscreen, though it says Macintosh", () => {
    expect(
      detectDevice(headers({ "user-agent": MAC_SAFARI }), { touchPoints: 5 }),
    ).toEqual({ kind: "tablet", platform: "iPadOS", model: "iPad" });
    expect(detectDevice(headers({ "user-agent": MAC_SAFARI }))).toEqual({
      kind: "laptop",
      platform: "macOS",
      model: null,
    });
  });

  it("reads Windows from the platform hint over the User-Agent", () => {
    expect(
      detectDevice(
        headers({
          "user-agent": WINDOWS_EDGE,
          "sec-ch-ua-platform": "Windows",
        }),
      ),
    ).toEqual({ kind: "desktop", platform: "Windows", model: null });
  });

  it("calls a phone a phone when an emulator leaves the mobile hint at ?0", () => {
    expect(
      detectDevice(
        headers({
          "user-agent": ANDROID_CHROME_REDUCED,
          "sec-ch-ua-platform": '"Android"',
          "sec-ch-ua-mobile": "?0",
        }),
      ).kind,
    ).toBe("phone");
  });

  it("trusts a mobile User-Agent over a contradicting desktop hint, as under emulation", () => {
    expect(
      detectDevice(
        headers({
          "user-agent": ANDROID_CHROME_REDUCED,
          "sec-ch-ua-platform": '"macOS"',
          "sec-ch-ua-mobile": "?0",
        }),
      ),
    ).toMatchObject({ platform: "Android", kind: "phone" });
  });

  it("drops a model that does not look like one", () => {
    expect(
      detectDevice(headers({ "user-agent": ANDROID_CHROME_REDUCED }), {
        model: "<script>alert(1)</script>",
      }).model,
    ).toBeNull();
    expect(
      detectDevice(headers({ "user-agent": ANDROID_CHROME_REDUCED }), {
        model: 42,
      }).model,
    ).toBeNull();
  });

  it("knows nothing about an unknown client, and says so", () => {
    expect(detectDevice(headers({}))).toEqual({
      kind: null,
      platform: null,
      model: null,
    });
  });
});

describe("describeDevice", () => {
  it("reads as a short line", () => {
    expect(
      describeDevice({ kind: "phone", platform: "Android", model: "Pixel 8" }),
    ).toBe("Pixel 8 · Android");
    expect(
      describeDevice({ kind: "phone", platform: "iOS", model: "iPhone" }),
    ).toBe("iPhone");
    expect(
      describeDevice({ kind: "tablet", platform: "Android", model: null }),
    ).toBe("Android tablet");
    expect(
      describeDevice({ kind: "laptop", platform: "macOS", model: null }),
    ).toBe("Mac");
    expect(
      describeDevice({ kind: null, platform: null, model: null }),
    ).toBeNull();
  });
});
