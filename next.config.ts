import type { NextConfig } from "next";
import packageJson from "./package.json" with { type: "json" };

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_WARDEN_VERSION: `v${packageJson.version}` },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          // Browsers ignore this when it arrives over plain HTTP, so it is
          // safe to send unconditionally and costs nothing in local dev. Two
          // years, subdomains included: Warden hands out OAuth tokens, and one
          // downgraded request is enough to take a session cookie with it.
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
          {
            key: "Permissions-Policy",
            value:
              "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
          },
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
  // The SDK ships runtime-selected transports that must remain Node modules;
  // bundling them into a route can break package-relative dynamic imports.
  serverExternalPackages: ["@modelcontextprotocol/sdk"],
};

export default nextConfig;
