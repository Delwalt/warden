import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEVELOPMENT_API_KEY, seed } from "./seed";

describe("development seed", () => {
  const directories: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("creates the development agent, policies, and pending approvals", () => {
    const directory = mkdtempSync(join(tmpdir(), "warden-seed-"));
    directories.push(directory);
    const databasePath = join(directory, "warden.db");
    const setupDatabase = new Database(databasePath);
    migrate(drizzle(setupDatabase), { migrationsFolder: "./drizzle" });
    setupDatabase.close();
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    seed(databasePath);

    const sqlite = new Database(databasePath);
    try {
      const agent = sqlite
        .prepare("SELECT id, api_key_hash FROM agents")
        .get() as { id: number; api_key_hash: string };
      const policies = sqlite
        .prepare("SELECT agent_id FROM policies ORDER BY id")
        .all() as Array<{ agent_id: number }>;
      const approvals = sqlite
        .prepare(
          "SELECT agent_id, status, request_details FROM approvals ORDER BY created_at",
        )
        .all() as Array<{
        agent_id: number;
        status: string;
        request_details: string;
      }>;

      expect(stdout).toHaveBeenCalledWith(
        `Development API key: ${DEVELOPMENT_API_KEY}\n`,
      );
      expect(agent.api_key_hash).not.toBe(DEVELOPMENT_API_KEY);
      expect(agent.api_key_hash).toBe(
        createHash("sha256").update(DEVELOPMENT_API_KEY).digest("hex"),
      );
      expect(policies).toHaveLength(2);
      expect(policies.every(({ agent_id }) => agent_id === agent.id)).toBe(
        true,
      );
      expect(approvals).toHaveLength(4);
      expect(approvals.every(({ agent_id }) => agent_id === agent.id)).toBe(
        true,
      );
      expect(approvals.every(({ status }) => status === "pending")).toBe(true);
      expect(
        approvals.map(({ request_details }) => JSON.parse(request_details)),
      ).toEqual([
        // Two carry the app and the matched rule the broker records today, so
        // the console's "why this is waiting" line is exercised in preview in
        // both its forms; the other two are shaped like rows written before it.
        {
          tool: "gmail_send",
          arguments: {
            to: "finance@example.com",
            subject: "Quarterly results",
            body: "Sensitive quarterly numbers",
          },
          app: "gmail",
          rule: "gmail_send",
        },
        {
          tool: "gmail_search",
          arguments: { query: "from:legal newer_than:30d" },
          app: "gmail",
          rule: "gmail_*",
        },
        {
          tool: "gmail_send",
          arguments: {
            to: "ops@example.com",
            subject: "Incident follow-up",
            body: "Internal incident details",
          },
        },
        {
          tool: "gmail_search",
          arguments: { query: "label:confidential has:attachment" },
        },
      ]);
    } finally {
      sqlite.close();
    }
  });

  it("runs as a script against a migrated database", () => {
    const directory = mkdtempSync(join(tmpdir(), "warden-seed-cli-"));
    directories.push(directory);
    const databasePath = join(directory, "warden.db");
    const setupDatabase = new Database(databasePath);
    migrate(drizzle(setupDatabase), { migrationsFolder: "./drizzle" });
    setupDatabase.close();

    const output = execFileSync("npm", ["run", "db:seed"], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: databasePath },
    });

    expect(output).toContain(`Development API key: ${DEVELOPMENT_API_KEY}`);
    const sqlite = new Database(databasePath);
    try {
      const agent = sqlite
        .prepare("SELECT id, api_key_hash FROM agents")
        .get() as { id: number; api_key_hash: string };
      const policies = sqlite
        .prepare("SELECT agent_id FROM policies")
        .all() as Array<{ agent_id: number }>;
      const approvals = sqlite
        .prepare("SELECT agent_id, status FROM approvals")
        .all() as Array<{ agent_id: number; status: string }>;

      expect(agent.api_key_hash).toBe(
        createHash("sha256").update(DEVELOPMENT_API_KEY).digest("hex"),
      );
      expect(policies).toHaveLength(2);
      expect(policies.every(({ agent_id }) => agent_id === agent.id)).toBe(
        true,
      );
      expect(approvals).toHaveLength(4);
      expect(
        approvals.every(
          ({ agent_id, status }) =>
            agent_id === agent.id && status === "pending",
        ),
      ).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it("can seed the same migrated database more than once", () => {
    const directory = mkdtempSync(join(tmpdir(), "warden-seed-repeat-"));
    directories.push(directory);
    const databasePath = join(directory, "warden.db");
    const setupDatabase = new Database(databasePath);
    migrate(drizzle(setupDatabase), { migrationsFolder: "./drizzle" });
    setupDatabase.close();
    vi.spyOn(process.stdout, "write").mockReturnValue(true);

    seed(databasePath);
    expect(() => seed(databasePath)).not.toThrow();

    const sqlite = new Database(databasePath);
    try {
      expect(
        sqlite.prepare("SELECT COUNT(*) AS count FROM agents").get(),
      ).toEqual({ count: 1 });
      expect(
        sqlite.prepare("SELECT COUNT(*) AS count FROM policies").get(),
      ).toEqual({ count: 2 });
      expect(
        sqlite.prepare("SELECT COUNT(*) AS count FROM approvals").get(),
      ).toEqual({ count: 4 });
    } finally {
      sqlite.close();
    }
  });
});
