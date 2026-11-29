import { asc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { policies } from "../db/schema";
import * as schema from "../db/schema";
import {
  documentToPolicies,
  policiesToDocument,
  type PolicyDocument,
} from "./document";

type PolicyDatabase = BetterSQLite3Database<typeof schema>;

export function loadPolicyDocument(
  database: PolicyDatabase,
  agentId: number,
): PolicyDocument {
  const rows = database
    .select()
    .from(policies)
    .where(eq(policies.agentId, agentId))
    .orderBy(asc(policies.id))
    .all();
  return policiesToDocument(rows);
}

/** Delete-then-insert makes the saved document authoritative: rules removed in the editor go. */
export function replacePolicyDocument(
  database: PolicyDatabase,
  agentId: number,
  document: PolicyDocument,
): void {
  database.transaction((tx) => {
    tx.delete(policies).where(eq(policies.agentId, agentId)).run();
    const rows = documentToPolicies(agentId, document);
    if (rows.length > 0) tx.insert(policies).values(rows).run();
  });
}
