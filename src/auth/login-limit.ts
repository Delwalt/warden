const FAILURE_WINDOW_MS = 15 * 60_000;

export const PER_CLIENT_MAX_FAILURES = 5;

// A shared bucket can't lock out an attacker, only you. Fifty tries is a lot of typos and very little scrypt.
export const SHARED_MAX_FAILURES = 50;

// Only X-Real-IP, which the proxy overwrites: the first X-Forwarded-For entry is client-written.
export function trustedClient(request: Request): string | null {
  if (process.env.WARDEN_TRUSTED_PROXY !== "true") return null;
  return request.headers.get("x-real-ip")?.trim() || null;
}

const failures = new Map<string, { count: number; startedAt: number }>();

export function isLoginRateLimited(
  key: string,
  max: number,
  now = Date.now(),
): boolean {
  const attempt = failures.get(key);
  if (!attempt) return false;
  if (now - attempt.startedAt >= FAILURE_WINDOW_MS) {
    failures.delete(key);
    return false;
  }
  return attempt.count >= max;
}

export function recordLoginFailure(key: string, now = Date.now()): void {
  const attempt = failures.get(key);
  if (!attempt || now - attempt.startedAt >= FAILURE_WINDOW_MS) {
    failures.set(key, { count: 1, startedAt: now });
    return;
  }
  attempt.count += 1;
}

export function clearLoginFailure(key: string): void {
  failures.delete(key);
}

export function clearLoginFailuresForTests(): void {
  failures.clear();
}
