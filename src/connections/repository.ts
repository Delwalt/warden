import { asc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { RegisteredApp } from "../apps";
import {
  appSeeds,
  connections,
  integrations,
  type Connection,
} from "../db/schema";
import * as schema from "../db/schema";
import { defaultSlugOf } from "./naming";

type ConnectionDatabase = BetterSQLite3Database<typeof schema>;

export function listConnections(database: ConnectionDatabase): Connection[] {
  return database.select().from(connections).orderBy(asc(connections.id)).all();
}

export function findConnection(
  database: ConnectionDatabase,
  slug: string,
): Connection | null {
  return (
    database
      .select()
      .from(connections)
      .where(eq(connections.slug, slug))
      .get() ?? null
  );
}

function hasCredential(database: ConnectionDatabase, key: string): boolean {
  return (
    database
      .select({ id: integrations.id })
      .from(integrations)
      .where(eq(integrations.type, key))
      .get() !== undefined
  );
}

export function syncConnections(
  database: ConnectionDatabase,
  apps: readonly RegisteredApp[],
  now = new Date(),
): void {
  database.transaction(() => {
    for (const app of apps) {
      const slug = defaultSlugOf(app);
      if (
        slug !== app.id &&
        hasCredential(database, app.id) &&
        !hasCredential(database, slug)
      ) {
        database
          .update(integrations)
          .set({ type: slug })
          .where(eq(integrations.type, app.id))
          .run();
      }

      // Seeded once and remembered, so a removed connection stays removed.
      if (app.authentication.type === "none") {
        const seeded = database
          .select({ appId: appSeeds.appId })
          .from(appSeeds)
          .where(eq(appSeeds.appId, app.id))
          .get();
        if (seeded) continue;
        const hasAny = database
          .select({ id: connections.id })
          .from(connections)
          .where(eq(connections.appId, app.id))
          .get();
        if (!hasAny && !findConnection(database, slug))
          database
            .insert(connections)
            .values({
              slug,
              appId: app.id,
              name: app.metadata.name,
              createdAt: now,
            })
            .run();
        database
          .insert(appSeeds)
          .values({ appId: app.id, seededAt: now })
          .run();
        continue;
      }

      if (!hasCredential(database, slug)) continue;
      if (findConnection(database, slug)) continue;
      database
        .insert(connections)
        .values({
          slug,
          appId: app.id,
          name: app.metadata.name,
          createdAt: now,
        })
        .run();
    }
  });
}
