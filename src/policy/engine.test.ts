import Database from "better-sqlite3";
import { and, eq } from "drizzle-orm";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agents, policies, rateLimitCounters } from "../db/schema";
import * as schema from "../db/schema";
import { createPolicyEngine } from "./engine";

describe("policy engine", () => {
  let sqlite: Database.Database;
  let db: BetterSQLite3Database<typeof schema>;
  let agentA: number;
  let agentB: number;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder: "./drizzle" });

    const insertedAgents = db
      .insert(agents)
      .values([
        { apiKeyHash: "agent-a", name: "Agent A", createdAt: new Date() },
        { apiKeyHash: "agent-b", name: "Agent B", createdAt: new Date() },
      ])
      .returning({ id: agents.id })
      .all();
    agentA = insertedAgents[0]!.id;
    agentB = insertedAgents[1]!.id;
  });

  afterEach(() => {
    sqlite.close();
  });

  it("denies an unmatched call by default without creating a counter", () => {
    const decision = createPolicyEngine(db).evaluate(agentA, "gmail_send", {
      to: "recipient@example.com",
    });

    // Deny by default: an agent may only do what a rule says it may do, so a
    // tool nobody has written a rule for is refused rather than allowed.
    expect(decision).toEqual({
      status: "denied",
      ruleMatched: null,
      reason: "No policy rule permits this tool.",
    });
    expect(db.select().from(rateLimitCounters).all()).toEqual([]);
  });

  it("scopes rules to a connection: a connection-less rule governs first connections only", () => {
    db.insert(policies)
      .values([
        {
          agentId: agentA,
          toolPattern: "gmail_*",
          decisionType: "allow",
          parameters: {},
        },
        {
          agentId: agentA,
          toolPattern: "gmail_office_send",
          connection: "gmail_office",
          decisionType: "deny",
          parameters: { reason: "Not from the office account" },
        },
      ])
      .run();
    const engine = createPolicyEngine(db);
    const first = { connection: "gmail", isFirstConnection: true };
    const office = { connection: "gmail_office", isFirstConnection: false };

    expect(engine.evaluate(agentA, "gmail_send", {}, first)).toMatchObject({
      status: "allowed",
      ruleMatched: "gmail_*",
    });
    // Matches gmail_* by name, but that rule is not this connection's.
    expect(
      engine.evaluate(agentA, "gmail_office_search", {}, office),
    ).toMatchObject({ status: "denied", ruleMatched: null });
    expect(
      engine.evaluate(agentA, "gmail_office_send", {}, office),
    ).toMatchObject({
      status: "denied",
      ruleMatched: "gmail_office_send",
      reason: "Not from the office account",
    });
    // Without a scope a call is on a first connection, as before connections.
    expect(engine.evaluate(agentA, "gmail_send", {})).toMatchObject({
      status: "allowed",
    });
  });

  it("applies a wildcard policy to every matching tool", () => {
    db.insert(policies)
      .values({
        agentId: agentA,
        toolPattern: "gmail_*",
        decisionType: "allow",
        parameters: {},
      })
      .run();
    const engine = createPolicyEngine(db);

    expect(engine.evaluate(agentA, "gmail_send", {})).toEqual({
      status: "allowed",
      ruleMatched: "gmail_*",
    });
    expect(engine.evaluate(agentA, "gmail_search", {})).toEqual({
      status: "allowed",
      ruleMatched: "gmail_*",
    });
  });

  it("prefers an exact policy to a matching wildcard policy", () => {
    db.insert(policies)
      .values([
        {
          agentId: agentA,
          toolPattern: "gmail_*",
          decisionType: "deny",
          parameters: { reason: "Gmail disabled" },
        },
        {
          agentId: agentA,
          toolPattern: "gmail_send",
          decisionType: "allow",
          parameters: {},
        },
      ])
      .run();
    const engine = createPolicyEngine(db);

    expect(engine.evaluate(agentA, "gmail_send", {})).toEqual({
      status: "allowed",
      ruleMatched: "gmail_send",
    });
    expect(engine.evaluate(agentA, "gmail_search", {})).toEqual({
      status: "denied",
      ruleMatched: "gmail_*",
      reason: "Gmail disabled",
    });
  });

  it("prefers a more specific wildcard to a broader matching wildcard", () => {
    db.insert(policies)
      .values([
        {
          agentId: agentA,
          toolPattern: "gmail_*",
          decisionType: "allow",
          parameters: {},
        },
        {
          agentId: agentA,
          toolPattern: "gmail_send*",
          decisionType: "deny",
          parameters: { reason: "Sending disabled" },
        },
      ])
      .run();
    const engine = createPolicyEngine(db);

    expect(engine.evaluate(agentA, "gmail_send", {})).toEqual({
      status: "denied",
      ruleMatched: "gmail_send*",
      reason: "Sending disabled",
    });
    expect(engine.evaluate(agentA, "gmail_search", {})).toEqual({
      status: "allowed",
      ruleMatched: "gmail_*",
    });
  });

  it("scopes policies to their agent", () => {
    db.insert(policies)
      .values({
        agentId: agentA,
        toolPattern: "github_push",
        decisionType: "deny",
        parameters: { reason: "Push disabled" },
      })
      .run();
    const engine = createPolicyEngine(db);

    expect(engine.evaluate(agentA, "github_push", {})).toEqual({
      status: "denied",
      ruleMatched: "github_push",
      reason: "Push disabled",
    });
    // Agent B has no rule of its own, so it is denied by default rather than
    // inheriting agent A's — scoping still holds, the default just changed.
    expect(engine.evaluate(agentB, "github_push", {})).toEqual({
      status: "denied",
      ruleMatched: null,
      reason: "No policy rule permits this tool.",
    });
  });

  it("increments a daily rate counter through the limit and rejects later calls", () => {
    addRateLimitPolicy(agentA, "gmail_send", 2);
    const engine = createPolicyEngine(db, {
      now: () => new Date("2026-08-30T12:00:00.000Z"),
    });

    expect(engine.evaluate(agentA, "gmail_send", {})).toEqual({
      status: "allowed",
      ruleMatched: "gmail_send",
      remaining: 1,
      resetAt: "2026-08-31T00:00:00.000Z",
    });
    expect(engine.evaluate(agentA, "gmail_send", {})).toEqual({
      status: "allowed",
      ruleMatched: "gmail_send",
      remaining: 0,
      resetAt: "2026-08-31T00:00:00.000Z",
    });
    expect(engine.evaluate(agentA, "gmail_send", {})).toEqual({
      status: "rate_limited",
      ruleMatched: "gmail_send",
      remaining: 0,
      resetAt: "2026-08-31T00:00:00.000Z",
    });
    expect(counterFor(agentA, "gmail_send")).toMatchObject({
      date: "2026-08-30",
      count: 2,
    });
  });

  it("resets a counter from the previous UTC date", () => {
    addRateLimitPolicy(agentA, "gmail_send", 2);
    db.insert(rateLimitCounters)
      .values({
        agentId: agentA,
        tool: "gmail_send",
        date: "2026-08-29",
        count: 2,
      })
      .run();

    const decision = createPolicyEngine(db, {
      now: () => new Date("2026-08-30T00:00:01.000Z"),
    }).evaluate(agentA, "gmail_send", {});

    expect(decision).toEqual({
      status: "allowed",
      ruleMatched: "gmail_send",
      remaining: 1,
      resetAt: "2026-08-31T00:00:00.000Z",
    });
    expect(db.select().from(rateLimitCounters).all()).toEqual([
      expect.objectContaining({ date: "2026-08-30", count: 1 }),
    ]);
  });

  it("treats calls immediately across midnight as different UTC days", () => {
    addRateLimitPolicy(agentA, "gmail_search", 3);
    let currentTime = new Date("2026-08-30T23:59:59.999Z");
    const engine = createPolicyEngine(db, { now: () => currentTime });

    expect(engine.evaluate(agentA, "gmail_search", {})).toMatchObject({
      status: "allowed",
      remaining: 2,
    });
    currentTime = new Date("2026-08-31T00:00:00.000Z");
    expect(engine.evaluate(agentA, "gmail_search", {})).toMatchObject({
      status: "allowed",
      remaining: 2,
      resetAt: "2026-09-01T00:00:00.000Z",
    });
    expect(counterFor(agentA, "gmail_search")).toMatchObject({
      date: "2026-08-31",
      count: 1,
    });
  });

  it("returns approval context without creating a rate counter", () => {
    db.insert(policies)
      .values({
        agentId: agentA,
        toolPattern: "gmail_send",
        decisionType: "require-approval",
        parameters: {},
      })
      .run();
    const params = { to: "recipient@example.com", subject: "Status" };

    expect(
      createPolicyEngine(db).evaluate(agentA, "gmail_send", params),
    ).toEqual({
      status: "pending_approval",
      ruleMatched: "gmail_send",
      agentId: agentA,
      toolName: "gmail_send",
      params,
    });
    expect(db.select().from(rateLimitCounters).all()).toEqual([]);
  });

  function addRateLimitPolicy(
    agentId: number,
    toolPattern: string,
    limit: number,
  ): void {
    db.insert(policies)
      .values({
        agentId,
        toolPattern,
        decisionType: "rate-limit",
        parameters: { limit },
      })
      .run();
  }

  function counterFor(agentId: number, tool: string) {
    return db
      .select()
      .from(rateLimitCounters)
      .where(
        and(
          eq(rateLimitCounters.agentId, agentId),
          eq(rateLimitCounters.tool, tool),
        ),
      )
      .get();
  }
});
