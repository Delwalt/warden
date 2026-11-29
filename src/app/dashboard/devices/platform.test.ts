import { describe, expect, it } from "vitest";
import {
  defaultDeviceName,
  deviceKind,
  isIosSafari,
  needsHomeScreenInstall,
} from "./platform";

const IOS_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const IOS_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36";
const DESKTOP_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

describe("defaultDeviceName", () => {
  it("names an Android Chrome device", () => {
    expect(defaultDeviceName(ANDROID_CHROME)).toBe("Chrome on Android");
  });

  it("names an iOS Safari device", () => {
    expect(defaultDeviceName(IOS_SAFARI)).toBe("Safari on iOS");
  });

  // iPadOS 13+ sends a desktop Macintosh UA; only the touchscreen gives it away.
  it("names a touchscreen Macintosh an iPad", () => {
    expect(defaultDeviceName(DESKTOP_SAFARI, 5)).toBe("Safari on iPad");
    expect(defaultDeviceName(DESKTOP_SAFARI)).toBe("Safari on Mac");
  });
});

describe("deviceKind", () => {
  it("reads the kind out of a generated name", () => {
    expect(deviceKind(defaultDeviceName(ANDROID_CHROME))).toBe("phone");
    expect(deviceKind(defaultDeviceName(IOS_SAFARI))).toBe("phone");
    expect(deviceKind(defaultDeviceName(DESKTOP_SAFARI, 5))).toBe("tablet");
    expect(deviceKind(defaultDeviceName(DESKTOP_SAFARI))).toBe("laptop");
  });

  it("survives a rename", () => {
    expect(deviceKind("Alex's iPhone")).toBe("phone");
    expect(deviceKind("Kitchen iPad")).toBe("tablet");
    expect(deviceKind("Work MacBook Pro")).toBe("laptop");
    expect(deviceKind("Windows box")).toBe("desktop");
  });

  it("falls back to a phone, which is what the list is for", () => {
    expect(deviceKind("Old spare")).toBe("phone");
  });
});

describe("isIosSafari", () => {
  it("is true for genuine Mobile Safari on iOS", () => {
    expect(isIosSafari(IOS_SAFARI)).toBe(true);
  });

  it("is false for Chrome on iOS despite its WebKit Safari token", () => {
    expect(isIosSafari(IOS_CHROME)).toBe(false);
  });

  it("is false for Android Chrome", () => {
    expect(isIosSafari(ANDROID_CHROME)).toBe(false);
  });

  it("is false for desktop Safari (not iOS)", () => {
    expect(isIosSafari(DESKTOP_SAFARI)).toBe(false);
  });
});

describe("needsHomeScreenInstall", () => {
  it("gates iOS Safari when not running standalone", () => {
    expect(needsHomeScreenInstall(IOS_SAFARI, false)).toBe(true);
  });

  it("does not gate iOS Safari once installed to the home screen", () => {
    expect(needsHomeScreenInstall(IOS_SAFARI, true)).toBe(false);
  });

  it("never gates Android/Chrome, installed or not", () => {
    expect(needsHomeScreenInstall(ANDROID_CHROME, false)).toBe(false);
    expect(needsHomeScreenInstall(ANDROID_CHROME, true)).toBe(false);
  });
});
