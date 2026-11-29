# Changelog

Notable changes to Warden. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-11-29

First public release.

### Added

- MCP gateway with per-agent keys, grants and rules: allow, deny, daily rate
  limits and require-approval.
- Approval queue in the console and on enrolled phones through web push.
- Built-in apps: Gmail, Google Calendar, Slack, GitHub, Gitea and X.
- Custom apps from the console: import any MCP server, or paste an app
  definition.
- Several accounts per app, each with its own tool names and rules.
- Encrypted credential vault, audit log with redaction of sensitive arguments.
- `scripts/setup.mjs` to generate keys and the console password.
- Docker image and Compose file, with an optional Caddy profile for HTTPS.
- Settings for the approval window and sign-in length.
- Optional key-in-address endpoint for clients that cannot send headers.

### Security

- Outbound requests that carry credentials refuse link-local and cloud
  metadata addresses (including IPv4-mapped IPv6), check what a name resolves
  to, and follow redirects only on the same host.
- Login and bad-key throttling trust only `X-Real-IP` from a configured proxy.

[0.1.0]: https://github.com/Delwalt/warden/releases/tag/v0.1.0
