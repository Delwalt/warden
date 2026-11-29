import { NextResponse } from "next/server";
import {
  DASHBOARD_SESSION_COOKIE,
  createDashboardSession,
  dashboardSessionCookie,
  verifyDashboardPassword,
} from "@/auth/dashboard";
import { safeRedirectPath } from "@/auth/request";
import {
  PER_CLIENT_MAX_FAILURES,
  SHARED_MAX_FAILURES,
  clearLoginFailure,
  isLoginRateLimited,
  recordLoginFailure,
  trustedClient,
} from "@/auth/login-limit";

const MAX_LOGIN_BODY_BYTES = 8_192;
const MAX_PASSWORD_CHARS = 1_024;

// Without a trusted proxy every client shares one bucket: coarser, but nobody
// can sidestep it by inventing a new IP header per request.
function limit(request: Request): { key: string; max: number } {
  const client = trustedClient(request);
  return client
    ? { key: client, max: PER_CLIENT_MAX_FAILURES }
    : { key: "shared", max: SHARED_MAX_FAILURES };
}

function redirect(path: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { location: safeRedirectPath(path), "cache-control": "no-store" },
  });
}

export async function POST(request: Request): Promise<Response> {
  const { key, max } = limit(request);
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (
    (Number.isFinite(contentLength) && contentLength > MAX_LOGIN_BODY_BYTES) ||
    isLoginRateLimited(key, max)
  ) {
    return redirect("/login?error=try-later");
  }
  const formData = await request.formData();
  const password = formData.get("password");
  if (
    typeof password !== "string" ||
    password.length > MAX_PASSWORD_CHARS ||
    !(await verifyDashboardPassword(password))
  ) {
    recordLoginFailure(key);
    return redirect("/login?error=invalid-password");
  }

  clearLoginFailure(key);
  const response = redirect("/dashboard/approvals");
  response.cookies.set(
    DASHBOARD_SESSION_COOKIE,
    createDashboardSession(),
    dashboardSessionCookie(request),
  );
  return response;
}
