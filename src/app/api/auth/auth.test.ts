import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DASHBOARD_SESSION_COOKIE,
  clearDashboardSessionsForTests,
  dashboardSessionCookie,
  hashDashboardPassword,
  isDashboardSessionValid,
  verifyDashboardPassword,
} from "@/auth/dashboard";
import { POST as login } from "./login/route";
import { clearLoginFailuresForTests } from "@/auth/login-limit";
import { POST as logout } from "./logout/route";

function loginRequest(
  password: string,
  url = "https://warden.test/api/auth/login",
): Request {
  return new Request(url, {
    body: new URLSearchParams({ password }),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    method: "POST",
  });
}

function sessionToken(response: Response): string {
  const cookie = response.headers.get("set-cookie") ?? "";
  const matched = cookie.match(
    new RegExp(`${DASHBOARD_SESSION_COOKIE}=([^;]+)`),
  );
  if (!matched) throw new Error("Expected a dashboard session cookie");
  return matched[1];
}

describe("dashboard authentication routes", () => {
  const originalHash = process.env.WARDEN_DASHBOARD_PASSWORD_HASH;
  const originalFixture = process.env.WARDEN_E2E_FIXTURE;

  beforeEach(async () => {
    clearDashboardSessionsForTests();
    clearLoginFailuresForTests();
    delete process.env.WARDEN_E2E_FIXTURE;
    process.env.WARDEN_DASHBOARD_PASSWORD_HASH = await hashDashboardPassword(
      "correct horse battery staple",
    );
  });

  afterEach(() => {
    clearDashboardSessionsForTests();
    clearLoginFailuresForTests();
    if (originalHash === undefined) {
      delete process.env.WARDEN_DASHBOARD_PASSWORD_HASH;
    } else {
      process.env.WARDEN_DASHBOARD_PASSWORD_HASH = originalHash;
    }
    if (originalFixture === undefined) {
      delete process.env.WARDEN_E2E_FIXTURE;
    } else {
      process.env.WARDEN_E2E_FIXTURE = originalFixture;
    }
  });

  it("writes a hash with no $ in it, and still accepts the older $ form", async () => {
    const hash = process.env.WARDEN_DASHBOARD_PASSWORD_HASH!;
    expect(hash).not.toContain("$");
    process.env.WARDEN_DASHBOARD_PASSWORD_HASH = hash.replaceAll(":", "$");
    expect(await verifyDashboardPassword("correct horse battery staple")).toBe(
      true,
    );
  });

  it("denies an incorrect password without issuing a session", async () => {
    const response = await login(loginRequest("incorrect password"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "/login?error=invalid-password",
    );
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("creates an opaque, secure session only after password verification", async () => {
    const response = await login(loginRequest("correct horse battery staple"));
    const cookie = response.headers.get("set-cookie") ?? "";
    const token = sessionToken(response);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/dashboard/approvals");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=lax");
    expect(cookie).not.toContain("correct horse battery staple");
    expect(isDashboardSessionValid(token)).toBe(true);
  });

  it("uses an HTTP-compatible cookie only for the end-to-end fixture", async () => {
    process.env.WARDEN_E2E_FIXTURE = "app-catalog";
    const loopback = new Request("http://127.0.0.1:3000/login");

    expect(dashboardSessionCookie(loopback).secure).toBe(false);
    expect(dashboardSessionCookie(loopback)).not.toHaveProperty("secure", true);

    const response = await login(
      loginRequest(
        "correct horse battery staple",
        "http://127.0.0.1:3000/api/auth/login",
      ),
    );
    expect(response.headers.get("set-cookie")).not.toContain("Secure");
  });

  it("never disables Secure cookies away from the loopback preview", () => {
    process.env.WARDEN_E2E_FIXTURE = "app-catalog";
    expect(
      dashboardSessionCookie(new Request("https://warden.test/login")).secure,
    ).toBe(true);
  });

  it("invalidates and expires a session on logout", async () => {
    const loginResponse = await login(
      loginRequest("correct horse battery staple"),
    );
    const token = sessionToken(loginResponse);
    const response = logout(
      new Request("https://warden.test/api/auth/logout", {
        headers: { cookie: `${DASHBOARD_SESSION_COOKIE}=${token}` },
        method: "POST",
      }),
    );

    expect(isDashboardSessionValid(token)).toBe(false);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("rejects a cross-site mutation even with a valid session", async () => {
    const loginResponse = await login(
      loginRequest("correct horse battery staple"),
    );
    const token = sessionToken(loginResponse);
    const { isDashboardRequestAuthenticated } =
      await import("@/auth/dashboard");
    expect(
      isDashboardRequestAuthenticated(
        new Request("https://warden.test/api/devices", {
          method: "POST",
          headers: {
            cookie: `${DASHBOARD_SESSION_COOKIE}=${token}`,
            origin: "https://attacker.test",
            host: "warden.test",
            "sec-fetch-site": "cross-site",
          },
        }),
      ),
    ).toBe(false);
  });

  it("fails closed when the configured value is absent or malformed", async () => {
    delete process.env.WARDEN_DASHBOARD_PASSWORD_HASH;
    expect(
      (await login(loginRequest("anything"))).headers.get("set-cookie"),
    ).toBeNull();

    process.env.WARDEN_DASHBOARD_PASSWORD_HASH = "not-a-password-hash";
    expect(
      (await login(loginRequest("anything"))).headers.get("set-cookie"),
    ).toBeNull();
  });
});
