import { NextResponse, type NextRequest } from "next/server";

// A nonce, not a static header: Next emits inline bootstrap scripts, and
// `'unsafe-inline'` would make script-src decorative.
function policy(nonce: string): string {
  return [
    "default-src 'self'",
    // 'self' is the fallback for browsers without 'strict-dynamic'.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    // Tailwind and Next emit inline <style>, and neither supports nonced styles.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    // Push subscriptions are made by the browser, not page script, so no push host here.
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function middleware(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const value = policy(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", value);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("content-security-policy", value);
  return response;
}

export const config = {
  // Documents only: /mcp holds an SSE channel open, and the APIs render no HTML.
  matcher: [
    {
      source:
        "/((?!api/|mcp|_next/static|_next/image|icons/|brand/|sw\\.js|manifest\\.webmanifest|favicon\\.ico).*)",
      missing: [{ type: "header", key: "next-router-prefetch" }],
    },
  ],
};
