import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { databasePath } from "./path";
import * as schema from "./schema";

interface DatabaseConnection {
  database: BetterSQLite3Database<typeof schema>;
  close: () => void;
}

export function openDatabase(): DatabaseConnection {
  const sqlite = new Database(databasePath());
  sqlite.pragma("foreign_keys = ON");
  return {
    database: drizzle(sqlite, { schema }),
    close: (): void => {
      sqlite.close();
    },
  };
}
