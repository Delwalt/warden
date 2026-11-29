import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "../db/schema";
import { integrations } from "../db/schema";

export type CredentialDatabase = BetterSQLite3Database<typeof schema>;

export interface StoredCredential {
  appId: string;
  encryptedPayload: string;
  status: "active" | "error" | "disconnected";
}

export class CredentialRepository {
  constructor(private readonly database: CredentialDatabase) {}

  find(appId: string): StoredCredential | null {
    const row = this.database
      .select()
      .from(integrations)
      .where(eq(integrations.type, appId))
      .get();
    return row
      ? {
          appId: row.type,
          encryptedPayload: row.encryptedCredentials,
          status: row.status,
        }
      : null;
  }

  replace(appId: string, encryptedPayload: string): void {
    this.database
      .insert(integrations)
      .values({
        type: appId,
        encryptedCredentials: encryptedPayload,
        status: "active",
      })
      .onConflictDoUpdate({
        target: integrations.type,
        set: { encryptedCredentials: encryptedPayload, status: "active" },
      })
      .run();
  }

  delete(appId: string): void {
    this.database
      .delete(integrations)
      .where(eq(integrations.type, appId))
      .run();
  }

  all(): StoredCredential[] {
    return this.database
      .select()
      .from(integrations)
      .all()
      .map((row) => ({
        appId: row.type,
        encryptedPayload: row.encryptedCredentials,
        status: row.status,
      }));
  }
}
