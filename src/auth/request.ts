import { isDashboardRequestAuthenticated } from "./dashboard";

/** Dashboard APIs are private even though browser navigation is guarded by the layout. */
export function dashboardApiUnauthorized(request: Request): Response | null {
  return isDashboardRequestAuthenticated(request)
    ? null
    : Response.json({ error: "Authentication is required." }, { status: 401 });
}

/** Origin-relative, so an untrusted Host header cannot pick where a cookie-issuing redirect goes. */
export function safeRedirectPath(path: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Error("Redirect path must be origin-relative.");
  }
  return path;
}
