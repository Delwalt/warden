import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agents } from "../db/schema";
import * as schema from "../db/schema";
import { parsePolicyDocument } from "./document";
import { createPolicyEngine } from "./engine";
import { loadPolicyDocument, replacePolicyDocument } from "./repository";

describe("policy document persistence", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let agentId: number;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    agentId = database
      .insert(agents)
      .values({
        apiKeyHash: createHash("sha256").update("k").digest("hex"),
        name: "agent",
        createdAt: new Date(),
      })
      .returning({ id: agents.id })
      .get().id;
  });

  afterEach(() => sqlite.close());

  function save(source: string): void {
    const parsed = parsePolicyDocument(source);
    if (!parsed.ok) throw new Error(parsed.error);
    replacePolicyDocument(database, agentId, parsed.document);
  }

  it("persists a saved document so it reloads unchanged", () => {
    save(
      JSON.stringify({
        rules: [{ tool: "gmail_search", decision: "allow" }],
      }),
    );
    expect(loadPolicyDocument(database, agentId)).toEqual({
      rules: [{ tool: "gmail_search", decision: "allow" }],
    });
  });

  it("governs the next evaluation without a restart", () => {
    const engine = createPolicyEngine(database);
    save(
      JSON.stringify({ rules: [{ tool: "gmail_search", decision: "allow" }] }),
    );
    expect(engine.evaluate(agentId, "gmail_search", {}).status).toBe("allowed");

    // Replacing the rule set takes effect immediately for the same engine.
    save(
      JSON.stringify({
        rules: [
          { tool: "gmail_search", decision: "deny", reason: "tightened" },
        ],
      }),
    );
    const decision = engine.evaluate(agentId, "gmail_search", {});
    expect(decision.status).toBe("denied");
  });

  it("drops rules removed from the document", () => {
    save(
      JSON.stringify({
        rules: [
          { tool: "gmail_search", decision: "allow" },
          { tool: "gmail_send", decision: "require-approval" },
        ],
      }),
    );
    save(JSON.stringify({ rules: [] }));
    expect(loadPolicyDocument(database, agentId)).toEqual({ rules: [] });
  });
});
