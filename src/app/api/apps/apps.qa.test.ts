import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DASHBOARD_SESSION_COOKIE,
  clearDashboardSessionsForTests,
  createDashboardSession,
} from "@/auth/dashboard";
import * as schema from "@/db/schema";
import { DELETE, PUT } from "./[appId]/route";
import { GET } from "./route";
import { GET as startOAuth } from "../oauth/[appId]/start/route";

const originalDatabase = process.env.DATABASE_URL;
const originalDefinitions = process.env.WARDEN_APP_DEFINITIONS_DIR;
const originalEncryptionKey = process.env.WARDEN_ENCRYPTION_KEY;

function definition(id: string, authentication: "apiKey" | "oauth2") {
  return {
    id,
    metadata: {
      name: `${id} name`,
      description: `${id} description`,
      icon: `${id}-icon`,
      version: "1",
    },
    authentication:
      authentication === "apiKey"
        ? { type: "apiKey", location: "header", name: "X-Key" }
        : {
            type: "oauth2",
            authorizationUrl: "https://provider.test/authorize",
            tokenUrl: "https://provider.test/token",
            scopes: [],
            authorizationParams: {},
            redirectUri: "https://warden.test/api/oauth/callback",
          },
    tools: [
      {
        name: `${id}_list`,
        description: "List records",
        parameters: {},
        execution: { method: "GET", url: "https://provider.test/records" },
      },
    ],
  };
}

function request(url: string, init: RequestInit = {}): Request {
  return new Request(url, {
    ...init,
    headers: {
      ...init.headers,
      cookie: `${DASHBOARD_SESSION_COOKIE}=${createDashboardSession()}`,
    },
  });
}

describe("catalog API acceptance scenarios", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "-app-api-"));
    const databasePath = join(directory, "warden.db");
    const sqlite = new Database(databasePath);
    migrate(drizzle(sqlite, { schema }), { migrationsFolder: "./drizzle" });
    sqlite.close();
    writeFileSync(
      join(directory, "api.json"),
      JSON.stringify(definition("api", "apiKey")),
    );
    writeFileSync(
      join(directory, "oauth.json"),
      JSON.stringify(definition("oauth", "oauth2")),
    );
    process.env.DATABASE_URL = databasePath;
    process.env.WARDEN_APP_DEFINITIONS_DIR = directory;
    process.env.WARDEN_ENCRYPTION_KEY = "0a".repeat(32);
    clearDashboardSessionsForTests();
  });

  afterEach(() => {
    clearDashboardSessionsForTests();
    if (originalDatabase === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabase;
    if (originalDefinitions === undefined)
      delete process.env.WARDEN_APP_DEFINITIONS_DIR;
    else process.env.WARDEN_APP_DEFINITIONS_DIR = originalDefinitions;
    if (originalEncryptionKey === undefined)
      delete process.env.WARDEN_ENCRYPTION_KEY;
    else process.env.WARDEN_ENCRYPTION_KEY = originalEncryptionKey;
    rmSync(directory, { recursive: true, force: true });
  });

  it("lists every registry app with its metadata and current connection status", async () => {
    const response = await GET(request("https://warden.test/api/apps"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      apps: expect.arrayContaining([
        expect.objectContaining({
          id: "api",
          metadata: {
            name: "api name",
            description: "api description",
            icon: "api-icon",
          },
          authentication: "apiKey",
          status: "disconnected",
        }),
        expect.objectContaining({
          id: "oauth",
          authentication: "oauth2",
          status: "disconnected",
        }),
      ]),
    });
  });

  it("connects an API-key app without returning its credential and disconnects it", async () => {
    const context = { params: Promise.resolve({ appId: "api" }) };
    const secret = "WARDEN_TEST_DO_NOT_RETURN_THIS_CREDENTIAL";
    const save = await PUT(
      request("https://warden.test/api/apps/api", {
        method: "PUT",
        body: JSON.stringify({ key: secret }),
        headers: { "content-type": "application/json" },
      }),
      context,
    );

    expect(save.status).toBe(200);
    expect(JSON.stringify(await save.json())).not.toContain(secret);
    expect(
      JSON.stringify(
        await (await GET(request("https://warden.test/api/apps"))).json(),
      ),
    ).not.toContain(secret);

    const disconnect = await DELETE(
      request("https://warden.test/api/apps/api", { method: "DELETE" }),
      context,
    );
    expect(disconnect.status).toBe(204);
    await expect(
      (await GET(request("https://warden.test/api/apps"))).json(),
    ).resolves.toMatchObject({
      apps: expect.arrayContaining([
        expect.objectContaining({ id: "api", status: "disconnected" }),
      ]),
    });
  });

  it("starts the shared OAuth flow only once client credentials are saved", async () => {
    const context = { params: Promise.resolve({ appId: "oauth" }) };

    // Unconfigured: there is nothing to identify Warden to the provider, so the
    // flow refuses rather than sending the user somewhere that would reject
    // them. The console does not offer Connect in this state either.
    const unconfigured = await startOAuth(
      request("https://warden.test/api/oauth/oauth/start"),
      { params: Promise.resolve({ appId: "oauth" }) },
    );
    expect(unconfigured.status).toBe(503);

    const saved = await PUT(
      request("https://warden.test/api/apps/oauth", {
        method: "PUT",
        body: JSON.stringify({
          clientId: "catalog-client",
          clientSecret: "catalog-secret",
        }),
      }),
      context,
    );
    expect(saved.status).toBe(200);
    // Saving them configures the app without connecting it: no account has
    // agreed to anything yet.
    await expect(
      (await GET(request("https://warden.test/api/apps"))).json(),
    ).resolves.toMatchObject({
      apps: expect.arrayContaining([
        expect.objectContaining({
          id: "oauth",
          status: "disconnected",
          clientConfigured: true,
        }),
      ]),
    });

    const response = await startOAuth(
      request("https://warden.test/api/oauth/oauth/start"),
      { params: Promise.resolve({ appId: "oauth" }) },
    );

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin).toBe("https://provider.test");
    expect(location.pathname).toBe("/authorize");
    expect(location.searchParams.get("client_id")).toBe("catalog-client");
    expect(location.searchParams.get("response_type")).toBe("code");
    expect(location.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
