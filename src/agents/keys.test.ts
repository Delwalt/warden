import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import {
  createApiKey,
  deleteApiKey,
  findAgentForApiKey,
  keyHint,
  listApiKeys,
} from "./keys";

describe("named API keys", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
  });

  afterEach(() => sqlite.close());

  it("reveals a newly generated key once while persisting only its hash", () => {
    const created = createApiKey(database, "Research agent");

    expect(created.plaintext).toMatch(/^wdn_[A-Za-z0-9_-]{43}$/);
    expect(listApiKeys(database)).toEqual([
      {
        id: created.id,
        name: "Research agent",
        createdAt: created.createdAt,
        keyHint: created.keyHint,
      },
    ]);
    const stored = database.select().from(schema.agents).get();
    expect(stored).toMatchObject({ name: "Research agent" });
    expect(stored?.apiKeyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(created.plaintext);
    expect(findAgentForApiKey(database, created.plaintext)).toEqual({
      id: created.id,
      name: "Research agent",
    });
  });

  it("keeps a hint long enough to identify a key and short enough to be useless", () => {
    const created = createApiKey(database, "Hinted agent");
    const body = created.plaintext.replace(/^wdn_/, "");

    expect(created.keyHint).toBe(`wdn_${body.slice(0, 3)}…${body.slice(-3)}`);
    // Six of forty-three base64url characters. Enough to match this row against
    // the key pasted into an agent's config; nowhere near enough to reconstruct
    // it, which is the whole reason it is safe to show.
    expect(created.keyHint).toHaveLength(11);
    expect(created.plaintext).not.toContain(created.keyHint);
    expect(keyHint(created.plaintext)).toBe(created.keyHint);
  });

  it("rejects a deleted key immediately", () => {
    const created = createApiKey(database, "Disposable agent");

    expect(deleteApiKey(database, created.id)).toBe(true);
    expect(listApiKeys(database)).toEqual([]);
    expect(findAgentForApiKey(database, created.plaintext)).toBeUndefined();
  });
});
