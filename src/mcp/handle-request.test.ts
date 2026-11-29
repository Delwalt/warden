import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearLoginFailuresForTests } from "../auth/login-limit";
import * as schema from "../db/schema";
import { handleMcpRequest } from "./server";

function call(key: string, ip = "203.0.113.9") {
  return handleMcpRequest(
    new Request("http://warden.test/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "x-real-ip": ip,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );
}

describe("handleMcpRequest", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "warden-mcp-"));
    process.env.DATABASE_URL = join(directory, "warden.db");
    const sqlite = new Database(process.env.DATABASE_URL);
    migrate(drizzle(sqlite, { schema }), { migrationsFolder: "./drizzle" });
    sqlite.close();
    clearLoginFailuresForTests();
  });

  afterEach(() => {
    delete process.env.DATABASE_URL;
    delete process.env.WARDEN_TRUSTED_PROXY;
    rmSync(directory, { recursive: true, force: true });
  });

  it("refuses a request without a valid key", async () => {
    expect((await call("wdn_nope")).status).toBe(401);
  });

  it("turns away a client that keeps sending bad keys, behind a trusted proxy", async () => {
    process.env.WARDEN_TRUSTED_PROXY = "true";
    for (let attempt = 0; attempt < 30; attempt += 1)
      expect((await call("wdn_nope")).status).toBe(401);
    expect((await call("wdn_nope")).status).toBe(429);
    expect((await call("wdn_nope", "198.51.100.4")).status).toBe(401);
  });

  it("does not count clients it cannot tell apart", async () => {
    for (let attempt = 0; attempt < 31; attempt += 1)
      expect((await call("wdn_nope")).status).toBe(401);
  });
});
