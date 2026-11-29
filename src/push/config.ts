// Read from the environment on every call, not cached, so rotated keys apply without a restart.

export interface VapidDetails {
  subject: string;
  publicKey: string;
  privateKey: string;
}

type Env = Record<string, string | undefined>;

const PUBLIC_KEY = "WARDEN_VAPID_PUBLIC_KEY";
const PRIVATE_KEY = "WARDEN_VAPID_PRIVATE_KEY";
const SUBJECT = "WARDEN_VAPID_SUBJECT";

export function getVapidPublicKey(env: Env = process.env): string | null {
  const key = env[PUBLIC_KEY];
  return key && key.length > 0 ? key : null;
}

/** Throws on any missing part: a partial identity fails opaquely at the push service. */
export function getVapidDetails(env: Env = process.env): VapidDetails {
  const publicKey = env[PUBLIC_KEY];
  const privateKey = env[PRIVATE_KEY];
  // web-push requires a contact subject and there is no safe default.
  const subject = env[SUBJECT];

  const missing = [
    !publicKey && PUBLIC_KEY,
    !privateKey && PRIVATE_KEY,
    !subject && SUBJECT,
  ].filter((name): name is string => Boolean(name));

  if (missing.length > 0) {
    throw new Error(
      `Web push is not configured: set ${missing.join(", ")}. ` +
        "Generate a VAPID key pair with `npx web-push generate-vapid-keys`.",
    );
  }

  return {
    subject: subject as string,
    publicKey: publicKey as string,
    privateKey: privateKey as string,
  };
}
