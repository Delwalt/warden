import { existsSync, unlinkSync } from "node:fs";
import { databasePath } from "../src/db/path";

const APP_CATALOG_FIXTURE = "app-catalog";

if (process.env.WARDEN_E2E_FIXTURE !== APP_CATALOG_FIXTURE) {
  throw new Error(
    "WARDEN_E2E_FIXTURE=app-catalog is required to reset the end-to-end test database.",
  );
}

// Unlinked rather than truncated: a server left over from an earlier run may
// still hold the old file open.
const database = databasePath();
for (const suffix of ["", "-wal", "-shm", "-journal"]) {
  const path = `${database}${suffix}`;
  if (existsSync(path)) {
    unlinkSync(path);
  }
}
