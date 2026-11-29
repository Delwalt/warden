import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiKey } from "@/agents/keys";
import * as schema from "@/db/schema";
import { POST } from "./route";

function call(key: string) {
  return POST(
    new Request(`http://warden.test/mcp/${key}`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
    { params: Promise.resolve({ key }) },
  );
}

describe("POST /mcp/:key", () => {
  let directory: string;
  let key: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "warden-key-url-"));
    process.env.DATABASE_URL = join(directory, "warden.db");
    const sqlite = new Database(process.env.DATABASE_URL);
    const database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    key = createApiKey(database, "ChatGPT").plaintext;
    sqlite.close();
  });

  afterEach(() => {
    delete process.env.DATABASE_URL;
    delete process.env.WARDEN_KEY_IN_URL;
    rmSync(directory, { recursive: true, force: true });
  });

  it("does not exist unless the operator turns it on", async () => {
    expect((await call(key)).status).toBe(404);
  });

  it("authenticates with the key in the address once turned on", async () => {
    process.env.WARDEN_KEY_IN_URL = "true";
    expect((await call("wdn_wrong")).status).toBe(401);
    const response = await call(key);
    expect(response.status).toBe(200);
    expect((await response.json()).result.tools).toEqual(expect.any(Array));
  });
});
