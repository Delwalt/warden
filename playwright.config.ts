import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.WARDEN_E2E_PORT ?? 3100);
const DATABASE = "./.e2e/warden.db";
// Specs read the server's database directly, so they need its path too.
process.env.DATABASE_URL ??= DATABASE;
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  use: { baseURL, trace: "on-first-retry" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command:
          "npm run build && npx tsx scripts/e2e-reset.ts && node scripts/migrate.mjs && npx tsx scripts/seed.ts && npx next start -H 127.0.0.1",
        url: `${baseURL}/health`,
        timeout: 240_000,
        reuseExistingServer: false,
        env: {
          PORT: String(PORT),
          DATABASE_URL: DATABASE,
          WARDEN_E2E_FIXTURE: "app-catalog",
          // The hash of the fixture password `warden-preview-only`.
          WARDEN_DASHBOARD_PASSWORD_HASH:
            "scrypt:16384:8:1:d2FyZGVuLXByZXZpZXctZml4dHVyZS1zYWx0LTAwMDE:4ffLqM9QkAYcYLhnOZ1iHo3DffbiNKdKKbh9mE0ySH6d1K12y7tTs9drWBh0qXqik0RMQK6nAM7MIR8hU8HTsw",
          WARDEN_APP_DEFINITIONS_EXTRA_DIR:
            "./tests/fixtures/app-catalog/rule-builder:./tests/fixtures/test-apps",
          WARDEN_CUSTOM_APPS_DIR: "./.e2e/custom-apps",
          // A fixed, non-secret key for a throwaway test database only.
          WARDEN_ENCRYPTION_KEY:
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        },
      },
});
