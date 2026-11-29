import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);

export const DASHBOARD_SESSION_COOKIE = "warden_dashboard_session";
function sessionTtlMs(): number {
  const hours = Number(process.env.WARDEN_SESSION_HOURS);
  const bounded =
    Number.isFinite(hours) && hours >= 1 ? Math.min(hours, 720) : 12;
  return bounded * 60 * 60 * 1000;
}
const DERIVED_KEY_BYTES = 64;
const SCRYPT_COST = 2 ** 14;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELIZATION = 1;

interface DashboardSession {
  expiresAt: number;
}

const sessions = new Map<string, DashboardSession>();

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function configuredPasswordHash(): string | null {
  const hash = process.env.WARDEN_DASHBOARD_PASSWORD_HASH;
  return hash && hash.length > 0 ? hash : null;
}

function parsePasswordHash(hash: string): {
  cost: number;
  blockSize: number;
  parallelization: number;
  salt: Buffer;
  derivedKey: Buffer;
} | null {
  const [algorithm, cost, blockSize, parallelization, salt, derivedKey] =
    // `:` survives .env files, which expand `$`.
    hash.split(/[$:]/u);
  if (
    algorithm !== "scrypt" ||
    !cost ||
    !blockSize ||
    !parallelization ||
    !salt ||
    !derivedKey
  ) {
    return null;
  }

  const parsed = {
    cost: Number(cost),
    blockSize: Number(blockSize),
    parallelization: Number(parallelization),
    salt: Buffer.from(salt, "base64url"),
    derivedKey: Buffer.from(derivedKey, "base64url"),
  };
  if (
    !Number.isSafeInteger(parsed.cost) ||
    !Number.isSafeInteger(parsed.blockSize) ||
    !Number.isSafeInteger(parsed.parallelization) ||
    parsed.cost !== SCRYPT_COST ||
    parsed.blockSize !== SCRYPT_BLOCK_SIZE ||
    parsed.parallelization !== SCRYPT_PARALLELIZATION ||
    parsed.salt.length < 16 ||
    parsed.derivedKey.length !== DERIVED_KEY_BYTES
  ) {
    return null;
  }
  return parsed;
}

export async function hashDashboardPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derivedKey = (await scrypt(
    password,
    salt,
    DERIVED_KEY_BYTES,
  )) as Buffer;
  return [
    "scrypt",
    SCRYPT_COST,
    SCRYPT_BLOCK_SIZE,
    SCRYPT_PARALLELIZATION,
    salt.toString("base64url"),
    derivedKey.toString("base64url"),
  ].join(":");
}

export async function verifyDashboardPassword(
  password: string,
): Promise<boolean> {
  const hash = configuredPasswordHash();
  if (!hash) return false;

  const parsed = parsePasswordHash(hash);
  if (!parsed) return false;
  const actual = (await scrypt(
    password,
    parsed.salt,
    DERIVED_KEY_BYTES,
  )) as Buffer;
  return timingSafeEqual(actual, parsed.derivedKey);
}

export function createDashboardSession(): string {
  const token = randomBytes(32).toString("base64url");
  sessions.set(tokenHash(token), { expiresAt: Date.now() + sessionTtlMs() });
  return token;
}

export function isDashboardSessionValid(token: string | undefined): boolean {
  if (!token) return false;
  const hashedToken = tokenHash(token);
  const session = sessions.get(hashedToken);
  if (!session) return false;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(hashedToken);
    return false;
  }
  return true;
}

export function isDashboardRequestAuthenticated(request: Request): boolean {
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) {
    if (request.headers.get("sec-fetch-site") === "cross-site") return false;
    const origin = request.headers.get("origin");
    const host = request.headers.get("host");
    if (origin && host) {
      try {
        if (new URL(origin).host !== host) return false;
      } catch {
        return false;
      }
    }
  }
  const cookie = request.headers.get("cookie");
  if (!cookie) return false;
  const token = cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${DASHBOARD_SESSION_COOKIE}=`))
    ?.slice(DASHBOARD_SESSION_COOKIE.length + 1);
  return isDashboardSessionValid(token);
}

export function invalidateDashboardSession(token: string | undefined): void {
  if (token) sessions.delete(tokenHash(token));
}

export function dashboardSessionCookie(request?: Request) {
  let loopback = false;
  if (request) {
    const hostname = new URL(request.url).hostname;
    loopback = hostname === "127.0.0.1" || hostname === "localhost";
  }
  const insecurePreview =
    loopback && process.env.WARDEN_E2E_FIXTURE === "app-catalog";
  return {
    httpOnly: true,
    maxAge: sessionTtlMs() / 1000,
    path: "/",
    sameSite: "lax" as const,
    // Only the e2e suite, on loopback over plain HTTP, gets a cookie without Secure.
    secure: !insecurePreview,
  };
}

/** Sessions are deliberately process-local to this instance. */
export function clearDashboardSessionsForTests(): void {
  sessions.clear();
}
