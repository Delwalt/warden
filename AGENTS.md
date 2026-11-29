# Working on Warden

Warden is a self-hosted MCP gateway: agents call one endpoint with their own
key, Warden checks each call against per-agent rules (allow, deny, rate-limit,
require approval), holds some for a person to approve, and makes the call with
credentials it keeps encrypted. Next.js 15 (App Router) + SQLite (Drizzle).

## Commands

```bash
npm run dev          # console and /mcp on http://localhost:3000
npm run check        # lint, format, typecheck, unit tests, build — what CI runs
npm test             # Vitest; `npx vitest run path/to/file.test.ts` for one file
npm run test:e2e     # Playwright; builds the app and starts its own server
npm run format:write # oxfmt
npm run db:generate  # new migration after editing src/db/schema.ts
```

Node 22 or 24 (`.nvmrc`; `nvm use`). Run `npm run check` before finishing a change.

## Where things are

| Path                         | What it is                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------- |
| `apps/*.json`                | Built-in app definitions (Gmail, GitHub, …). Format: `docs/apps.md`.          |
| `src/apps/`                  | Definition schema, registry loader, custom apps, MCP-server import.           |
| `src/mcp/`                   | The `/mcp` endpoint: auth, tool listing, policy check, dispatch, holds.       |
| `src/agents/`, `src/grants/` | Agent keys (stored as SHA-256 hashes) and which apps each agent may use.      |
| `src/catalog/`               | The app catalog the console shows, with each app's connection status.         |
| `src/policy/`                | Rule documents and the engine that decides allow / deny / limit / approve.    |
| `src/approvals/`             | Held calls: storage, expiry, who may resolve them, one-line summaries.        |
| `src/integrations/`          | Turns a definition's tool into an HTTP request or an MCP `tools/call`.        |
| `src/connections/`           | Accounts: one app can have several, each with its own slug and tool names.    |
| `src/credentials/`           | The encrypted vault (AES-256-GCM, `src/lib/crypto.ts`).                       |
| `src/oauth/`                 | OAuth sign-in, token refresh, revocation.                                     |
| `src/auth/`                  | Console password, sessions, login and bad-key throttling.                     |
| `src/push/`                  | Web push to enrolled phones.                                                  |
| `src/audit/`                 | The audit log.                                                                |
| `src/db/`                    | Drizzle schema and connection. Migrations live in `drizzle/`.                 |
| `src/app/`                   | Next.js routes: `dashboard/` (console UI), `api/` (console JSON API), `mcp/`. |
| `src/components/ui/`         | Shared console UI: buttons, pills, states.                                    |
| `scripts/`                   | `setup.mjs` (writes `.env`), `migrate.mjs`, seed and e2e helpers.             |
| `tests/e2e/`                 | Playwright specs. `tests/fixtures/` holds test-only app definitions.          |
| `docs/`                      | User docs: connecting AI tools, writing app definitions.                      |
| `landing/`                   | The static landing page, deployed to GitHub Pages.                            |

Unit tests sit next to the code they test (`*.test.ts`, `*.qa.test.ts`).

## Conventions

- **Fail closed.** Anything not explicitly allowed is denied; an unknown app or
  tool is never listed to an agent. Keep it that way.
- **Credentials never leave the server.** Not in responses, logs, audit rows or
  error messages. Parameters marked `sensitive` are redacted in the audit log.
- **Adding an app** means adding a JSON file in `apps/` (and a test beside the
  others in `src/apps/`), not code. Reach for code only when the definition
  format cannot express something, and extend the format.
- **Settings** are environment variables, documented in `README.md` and
  `.env.example`. Read them at call time, not at import time.
- **Database changes** go through `src/db/schema.ts` and `npm run db:generate`; the path comes from `databasePath()` in `src/db/path.ts`;
  never edit an existing migration.
- **Comments** only for a non-obvious _why_. Clear names over narration.
- **UI** follows the console's existing tokens in `src/app/globals.css`: status
  colours mean one thing each (amber waiting, green done, red refused).
- Dependencies are kept few on purpose. Prefer the platform (`node:crypto`,
  `fetch`) over a new package, and justify any new runtime dependency.
