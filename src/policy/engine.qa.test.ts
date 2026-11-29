import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agents, policies, rateLimitCounters } from "../db/schema";
import * as schema from "../db/schema";
import { evaluate } from "./engine";

describe("policy engine public evaluate entry point", () => {
  let databaseDirectory: string;
  let databasePath: string;
  let previousDatabaseUrl: string | undefined;

  beforeEach(() => {
    previousDatabaseUrl = process.env.DATABASE_URL;
    databaseDirectory = mkdtempSync(join(tmpdir(), "warden-policy-qa-"));
    databasePath = join(databaseDirectory, "policy.db");
    process.env.DATABASE_URL = databasePath;

    const sqlite = new Database(databasePath);
    migrate(drizzle(sqlite, { schema }), { migrationsFolder: "./drizzle" });
    sqlite.close();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (previousDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    rmSync(databaseDirectory, { recursive: true, force: true });
  });

  it("reads the most specific stored policy through the production API", () => {
    const sqlite = new Database(databasePath);
    const db = drizzle(sqlite, { schema });
    const agentId = db
      .insert(agents)
      .values({
        apiKeyHash: "qa-agent",
        name: "QA Agent",
        createdAt: new Date(),
      })
      .returning({ id: agents.id })
      .get().id;
    db.insert(policies)
      .values([
        {
          agentId,
          toolPattern: "gmail_*",
          decisionType: "deny",
          parameters: { reason: "Gmail disabled" },
        },
        {
          agentId,
          toolPattern: "gmail_send",
          decisionType: "require-approval",
          parameters: {},
        },
      ])
      .run();
    sqlite.close();
    const params = { to: "recipient@example.com" };

    expect(evaluate(agentId, "gmail_send", params)).toEqual({
      status: "pending_approval",
      ruleMatched: "gmail_send",
      agentId,
      toolName: "gmail_send",
      params,
    });
    expect(evaluate(agentId, "gmail_search", {})).toEqual({
      status: "denied",
      ruleMatched: "gmail_*",
      reason: "Gmail disabled",
    });
  });

  it("persists and enforces a UTC-day counter across production API calls", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-30T23:59:59.000Z"));
    const sqlite = new Database(databasePath);
    const db = drizzle(sqlite, { schema });
    const agentId = db
      .insert(agents)
      .values({
        apiKeyHash: "limited-agent",
        name: "Limited Agent",
        createdAt: new Date(),
      })
      .returning({ id: agents.id })
      .get().id;
    db.insert(policies)
      .values({
        agentId,
        toolPattern: "github_push",
        decisionType: "rate-limit",
        parameters: { limit: 1 },
      })
      .run();
    sqlite.close();

    expect(evaluate(agentId, "github_push", {})).toEqual({
      status: "allowed",
      ruleMatched: "github_push",
      remaining: 0,
      resetAt: "2026-08-31T00:00:00.000Z",
    });
    expect(evaluate(agentId, "github_push", {})).toEqual({
      status: "rate_limited",
      ruleMatched: "github_push",
      remaining: 0,
      resetAt: "2026-08-31T00:00:00.000Z",
    });

    vi.setSystemTime(new Date("2026-08-31T00:00:00.000Z"));
    expect(evaluate(agentId, "github_push", {})).toMatchObject({
      status: "allowed",
      remaining: 0,
    });

    const verificationSqlite = new Database(databasePath);
    const verificationDb = drizzle(verificationSqlite, { schema });
    expect(
      verificationDb
        .select()
        .from(rateLimitCounters)
        .where(eq(rateLimitCounters.agentId, agentId))
        .all(),
    ).toEqual([expect.objectContaining({ date: "2026-08-31", count: 1 })]);
    verificationSqlite.close();
  });
});
