// Applies pending migrations on start with drizzle-orm's own migrator, so the
// production image needn't carry drizzle-kit.
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

if (Number(process.versions.node.split(".")[0]) < 22) {
  console.error(`Warden needs Node 22 or newer; this is ${process.version}.`);
  process.exit(1);
}

const MIGRATIONS = "./drizzle";
// The last migration before the history was squashed into 0000_initial.
const PRE_SQUASH_HEAD = 1791610619822;

// A database built by the pre-squash chain already has the baseline schema;
// record the baseline as applied instead of creating every table again.
function adoptPreSquashDatabase(sqlite) {
  const tracked = sqlite
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
    )
    .get();
  if (!tracked) return;
  const { latest } = sqlite
    .prepare("SELECT max(created_at) AS latest FROM __drizzle_migrations")
    .get();
  if (latest === null || latest > PRE_SQUASH_HEAD) return;
  if (latest < PRE_SQUASH_HEAD)
    throw new Error(
      "This database is from an older pre-release build of Warden; bring it fully up to date with that build first.",
    );
  const [baseline] = JSON.parse(
    readFileSync(`${MIGRATIONS}/meta/_journal.json`, "utf8"),
  ).entries;
  const sql = readFileSync(`${MIGRATIONS}/${baseline.tag}.sql`, "utf8");
  sqlite
    .prepare(
      "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
    )
    .run(createHash("sha256").update(sql).digest("hex"), baseline.when);
}

const url = process.env.DATABASE_URL || "./data/warden.db";
mkdirSync(dirname(url), { recursive: true });
const sqlite = new Database(url);
sqlite.pragma("foreign_keys = ON");
try {
  adoptPreSquashDatabase(sqlite);
  migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
  console.log(`Migrations applied to ${url}.`);
} finally {
  sqlite.close();
}
