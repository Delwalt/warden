# Security

Warden holds live credentials for the accounts it connects, so it is built to
fail closed and to keep those credentials away from the agents that use them.

## Reporting a vulnerability

Please report privately through GitHub's **Report a vulnerability** button on
this repository (Security → Advisories) rather than in a public issue. Include
what you found, how to reproduce it, and what it lets someone do. You should
hear back within a week.

## What Warden protects

- **Credentials are never shown to agents.** Tokens, keys and OAuth clients
  are encrypted with AES-256-GCM under `WARDEN_ENCRYPTION_KEY` and used only on
  the server, on the last hop to the provider.
- **Deny by default.** An agent sees only the apps granted to it, and a call
  runs only when a rule allows it. Tools marked `approval: required` are held
  for a person even under an allow rule.
- **One approval, one call.** An approval runs exactly the arguments the person
  saw, once, within 24 hours. A second tap, a changed rule or a withdrawn grant
  stops it.
- **Agent keys** are 32 random bytes, stored only as SHA-256 hashes.
- **The console** uses a scrypt-hashed password, an `HttpOnly`, `Secure`,
  `SameSite=Lax` session cookie, a nonce-based Content Security Policy, and a
  login limiter.
- **Outbound requests** go only to `https` URLs, or `http` on private
  addresses (loopback, RFC 1918, Tailscale, IPv6 ULA, `.local`, single-label
  names). Link-local and cloud-metadata addresses are refused, including in
  IPv4-mapped IPv6 form and when a name resolves to one. Redirects are followed
  only on the same host, each hop checked again. Path parameters cannot climb
  out of their URL segment.
- **Audit log.** Every call and decision is recorded; parameters marked
  `sensitive` are redacted.

## What it assumes

- **One trusted operator.** Whoever has the console password, the `.env` file
  or the database can use every connected account.
- **A single process.** Sessions, OAuth state and login limits live in memory.
  Running several replicas behind a load balancer is not supported.
- **A private deployment.** Run Warden behind HTTPS on a private network or a
  proxy you control. Set `WARDEN_TRUSTED_PROXY=true` only when that proxy
  overwrites `X-Real-IP` with the client address; otherwise anyone could forge
  it. `X-Forwarded-For` is never trusted.
- **App definitions are trusted.** A definition decides where requests and
  credentials go. Only add definitions and MCP servers you trust.

## Backups

The `.env` file and the data directory (`warden.db`, `custom-apps/`) together
are a backup; either alone is not. Losing `WARDEN_ENCRYPTION_KEY` makes every
stored credential unreadable.
