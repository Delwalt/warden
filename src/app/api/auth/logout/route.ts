import { NextResponse } from "next/server";
import {
  DASHBOARD_SESSION_COOKIE,
  dashboardSessionCookie,
  invalidateDashboardSession,
} from "@/auth/dashboard";
import { safeRedirectPath } from "@/auth/request";

export function POST(request: Request): Response {
  const token = request.headers
    .get("cookie")
    ?.split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${DASHBOARD_SESSION_COOKIE}=`))
    ?.slice(DASHBOARD_SESSION_COOKIE.length + 1);
  invalidateDashboardSession(token);

  const response = new NextResponse(null, {
    status: 303,
    headers: {
      location: safeRedirectPath("/login"),
      "cache-control": "no-store",
    },
  });
  response.cookies.set(DASHBOARD_SESSION_COOKIE, "", {
    ...dashboardSessionCookie(request),
    maxAge: 0,
  });
  return response;
}
