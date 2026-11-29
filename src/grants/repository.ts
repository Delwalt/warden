import { and, asc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { agentAppGrants, type AgentAppGrant } from "../db/schema";
import * as schema from "../db/schema";

type GrantDatabase = BetterSQLite3Database<typeof schema>;

/** Read fresh on every request: a revoke must take effect on the agent's next call, with no cache. */
export function grantedAppIds(
  database: GrantDatabase,
  agentId: number,
): Set<string> {
  return new Set(
    database
      .select({ appId: agentAppGrants.appId })
      .from(agentAppGrants)
      .where(eq(agentAppGrants.agentId, agentId))
      .all()
      .map((row) => row.appId),
  );
}

export function isAppGranted(
  database: GrantDatabase,
  agentId: number,
  appId: string,
): boolean {
  return (
    database
      .select({ id: agentAppGrants.id })
      .from(agentAppGrants)
      .where(
        and(
          eq(agentAppGrants.agentId, agentId),
          eq(agentAppGrants.appId, appId),
        ),
      )
      .get() !== undefined
  );
}

export function listGrants(
  database: GrantDatabase,
  agentId: number,
): AgentAppGrant[] {
  return database
    .select()
    .from(agentAppGrants)
    .where(eq(agentAppGrants.agentId, agentId))
    .orderBy(asc(agentAppGrants.appId))
    .all();
}

/** Idempotent, so a replayed request cannot leave a duplicate that a later revoke half-removes. */
export function grantApp(
  database: GrantDatabase,
  agentId: number,
  appId: string,
  createdAt = new Date(),
): void {
  database
    .insert(agentAppGrants)
    .values({ agentId, appId, createdAt })
    .onConflictDoNothing()
    .run();
}

export function revokeApp(
  database: GrantDatabase,
  agentId: number,
  appId: string,
): void {
  database
    .delete(agentAppGrants)
    .where(
      and(eq(agentAppGrants.agentId, agentId), eq(agentAppGrants.appId, appId)),
    )
    .run();
}

export function replaceGrants(
  database: GrantDatabase,
  agentId: number,
  appIds: Iterable<string>,
): void {
  const requested = new Set(appIds);
  const current = new Set(
    listGrants(database, agentId).map((grant) => grant.appId),
  );
  for (const appId of requested)
    if (!current.has(appId)) grantApp(database, agentId, appId);
  for (const appId of current)
    if (!requested.has(appId)) revokeApp(database, agentId, appId);
}

/** A grant naming an app instead of a slug still covers that app's first connection. */
export function isConnectionGranted(
  granted: ReadonlySet<string>,
  integration: { type: string; grantAliases?: readonly string[] },
): boolean {
  return (
    granted.has(integration.type) ||
    (integration.grantAliases ?? []).some((alias) => granted.has(alias))
  );
}
