// The page sends the model via getHighEntropyValues because Chrome on Android freezes its
// User-Agent to "Android 10; K". Safari sends no hints, so an iPhone is just "iPhone".

export type DeviceKind = "phone" | "tablet" | "laptop" | "desktop";
export type DevicePlatform =
  | "iOS"
  | "iPadOS"
  | "Android"
  | "macOS"
  | "Windows"
  | "ChromeOS"
  | "Linux";

export interface DeviceIdentity {
  kind: DeviceKind | null;
  platform: DevicePlatform | null;
  model: string | null;
}

export interface DeviceHints {
  model?: unknown;
  touchPoints?: unknown;
}

function unquote(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/^"|"$/gu, "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

// Shown on screen, so anything that doesn't look like a model is dropped, never stored.
function cleanModel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 40) return null;
  if (!/^[\p{L}\p{N} ._()+-]+$/u.test(trimmed)) return null;
  // Android's frozen User-Agent placeholder.
  if (trimmed === "K") return null;
  return trimmed;
}

function platformFromHint(hint: string | null): DevicePlatform | null {
  switch (hint?.toLowerCase()) {
    case "android":
      return "Android";
    case "ios":
      return "iOS";
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "chrome os":
    case "chromeos":
      return "ChromeOS";
    case "linux":
      return "Linux";
    default:
      return null;
  }
}

function platformFromUserAgent(userAgent: string): DevicePlatform | null {
  if (/iPad/u.test(userAgent)) return "iPadOS";
  if (/iPhone|iPod/u.test(userAgent)) return "iOS";
  if (/Android/u.test(userAgent)) return "Android";
  if (/CrOS/u.test(userAgent)) return "ChromeOS";
  if (/Macintosh|Mac OS X/u.test(userAgent)) return "macOS";
  if (/Windows/u.test(userAgent)) return "Windows";
  if (/Linux/u.test(userAgent)) return "Linux";
  return null;
}

export function detectDevice(
  headers: Headers,
  hints: DeviceHints = {},
): DeviceIdentity {
  const userAgent = headers.get("user-agent") ?? "";
  const touchPoints =
    typeof hints.touchPoints === "number" && Number.isFinite(hints.touchPoints)
      ? hints.touchPoints
      : 0;

  // Device emulation sets the User-Agent but leaves the host's hint; a real device never
  // disagrees, and a desktop has no reason to claim to be a phone.
  const fromAgent = platformFromUserAgent(userAgent);
  const fromHint = platformFromHint(unquote(headers.get("sec-ch-ua-platform")));
  const agentIsMobile =
    fromAgent === "iOS" || fromAgent === "iPadOS" || fromAgent === "Android";
  const hintsContradict =
    agentIsMobile && fromHint !== null && fromHint !== fromAgent;
  let platform = hintsContradict ? fromAgent : (fromHint ?? fromAgent);
  const mobileHint = hintsContradict ? null : headers.get("sec-ch-ua-mobile");
  // iPadOS 13+ says Macintosh; a touchscreen is the only thing separating it from a Mac.
  if (platform === "macOS" && touchPoints > 1) platform = "iPadOS";

  let kind: DeviceKind | null;
  switch (platform) {
    case "iOS":
      kind = "phone";
      break;
    case "iPadOS":
      kind = "tablet";
      break;
    case "Android":
      // Emulators set the User-Agent but leave the mobile hint at the host's ?0.
      kind =
        /Mobile/u.test(userAgent) || mobileHint === "?1" ? "phone" : "tablet";
      break;
    case "macOS":
    case "ChromeOS":
      kind = "laptop";
      break;
    case "Windows":
    case "Linux":
      kind = "desktop";
      break;
    default:
      kind = null;
  }

  const model =
    cleanModel(hints.model) ??
    (platform === "iOS" ? "iPhone" : platform === "iPadOS" ? "iPad" : null);

  return { kind, platform, model };
}

export function describeDevice(identity: {
  kind: DeviceKind | null;
  platform: DevicePlatform | null;
  model: string | null;
}): string | null {
  const { kind, platform, model } = identity;
  if (model === "iPhone" || model === "iPad") return model;
  if (model && platform) return `${model} · ${platform}`;
  if (model) return model;
  if (platform === "Android") {
    return kind === "tablet" ? "Android tablet" : "Android phone";
  }
  if (platform === "macOS") return "Mac";
  if (platform === "Windows") return "Windows PC";
  return platform;
}
