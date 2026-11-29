import { createHash, randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { agents } from "@/db/schema";
import type { McpDatabase } from "@/mcp/server";

export interface ApiKeySummary {
  id: number;
  name: string;
  createdAt: Date;
  keyHint: string | null;
}

export interface CreatedApiKey extends ApiKeySummary {
  plaintext: string;
}

function hashApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

/** 36 bits of a 256-bit secret: worth nothing to an attacker, everything to someone with two configs. */
export function keyHint(plaintext: string): string {
  const body = plaintext.replace(/^wdn_/, "");
  return `wdn_${body.slice(0, 3)}…${body.slice(-3)}`;
}

export function createApiKey(
  database: McpDatabase,
  name: string,
): CreatedApiKey {
  // 256 bits of entropy make a fast unsalted hash safe for lookup.
  const plaintext = `wdn_${randomBytes(32).toString("base64url")}`;
  const createdAt = new Date();
  const key = database
    .insert(agents)
    .values({
      name,
      apiKeyHash: hashApiKey(plaintext),
      createdAt,
      keyHint: keyHint(plaintext),
    })
    .returning({
      id: agents.id,
      name: agents.name,
      createdAt: agents.createdAt,
      keyHint: agents.keyHint,
    })
    .get();

  return { ...key, plaintext };
}

export function listApiKeys(database: McpDatabase): ApiKeySummary[] {
  return database
    .select({
      id: agents.id,
      name: agents.name,
      createdAt: agents.createdAt,
      keyHint: agents.keyHint,
    })
    .from(agents)
    .orderBy(desc(agents.createdAt), desc(agents.id))
    .all();
}

export function deleteApiKey(database: McpDatabase, id: number): boolean {
  return database.delete(agents).where(eq(agents.id, id)).run().changes > 0;
}

export function findAgentForApiKey(database: McpDatabase, apiKey: string) {
  return database
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(eq(agents.apiKeyHash, hashApiKey(apiKey)))
    .get();
}
