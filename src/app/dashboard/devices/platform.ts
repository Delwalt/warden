function browserName(userAgent: string): string {
  if (/CriOS/.test(userAgent)) return "Chrome";
  if (/FxiOS/.test(userAgent)) return "Firefox";
  if (/EdgiOS|Edg\//.test(userAgent)) return "Edge";
  if (/Chrome/.test(userAgent)) return "Chrome";
  if (/Firefox/.test(userAgent)) return "Firefox";
  if (/Safari/.test(userAgent)) return "Safari";
  return "Browser";
}

function osName(userAgent: string, maxTouchPoints: number): string {
  // iPadOS 13+ claims to be a Macintosh; only a touchscreen separates it from a real Mac.
  if (/Macintosh|Mac OS X/.test(userAgent) && maxTouchPoints > 1) return "iPad";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/iPhone|iPod/.test(userAgent)) return "iOS";
  if (/Android/.test(userAgent)) return "Android";
  if (/Macintosh|Mac OS X/.test(userAgent)) return "Mac";
  if (/Windows/.test(userAgent)) return "Windows";
  if (/Linux/.test(userAgent)) return "Linux";
  return "device";
}

export function defaultDeviceName(
  userAgent: string,
  maxTouchPoints = 0,
  model?: string | null,
): string {
  if (model) return `${model} · ${browserName(userAgent)}`;
  return `${browserName(userAgent)} on ${osName(userAgent, maxTouchPoints)}`;
}

interface UserAgentData {
  getHighEntropyValues?: (hints: string[]) => Promise<{ model?: string }>;
}

/** Never throws: every field is a nicety. */
export async function deviceHints(): Promise<{
  model?: string;
  touchPoints: number;
}> {
  const touchPoints = navigator.maxTouchPoints ?? 0;
  const data = (navigator as Navigator & { userAgentData?: UserAgentData })
    .userAgentData;
  try {
    const values = await data?.getHighEntropyValues?.(["model"]);
    const model = values?.model?.trim();
    return model ? { model, touchPoints } : { touchPoints };
  } catch {
    return { touchPoints };
  }
}

export type DeviceKind = "phone" | "tablet" | "laptop" | "desktop";

/** Fallback for rows enrolled before the kind was stored: guesses from the name. */
export function deviceKind(name: string): DeviceKind {
  if (/\bipad\b|tablet|surface/i.test(name)) return "tablet";
  if (/\bimac\b|windows|linux|desktop\b|\bpc\b/i.test(name)) {
    return "desktop";
  }
  if (/macbook|\bmac\b|laptop/i.test(name)) return "laptop";
  return "phone";
}

// Chrome/Firefox/Edge on iOS still say "Safari"; only genuine Mobile Safari lacks
// their tokens.
export function isIosSafari(userAgent: string): boolean {
  const isIos = /iPhone|iPad|iPod/.test(userAgent);
  const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS/.test(userAgent);
  return isIos && /Safari/.test(userAgent) && !isOtherIosBrowser;
}

// iOS Safari delivers web push only to an installed (standalone) PWA.
export function needsHomeScreenInstall(
  userAgent: string,
  isStandalone: boolean,
): boolean {
  return isIosSafari(userAgent) && !isStandalone;
}
