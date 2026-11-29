import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { CredentialRepository } from "@/credentials/repository";
import { CredentialService, type CredentialSet } from "@/credentials/service";
import { openDatabase } from "@/db/client";
import {
  disconnectCatalogApp,
  listCatalogApps,
  saveApiKeyCredential,
} from "./service";

const directories: string[] = [];
const originalDefinitions = process.env.WARDEN_APP_DEFINITIONS_DIR;
const originalDatabase = process.env.DATABASE_URL;
const originalKey = process.env.WARDEN_ENCRYPTION_KEY;

function definition(id: string, type: "apiKey" | "oauth2") {
  return {
    id,
    metadata: {
      name: `${id} app`,
      description: `${id} description`,
      icon: `${id}-icon`,
      version: "1",
    },
    authentication:
      type === "apiKey"
        ? { type, location: "header", name: "X-Key" }
        : {
            type,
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

async function setup(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "-catalog-"));
  directories.push(directory);
  const database = join(directory, "warden.db");
  const sqlite = new Database(database);
  migrate(drizzle(sqlite), { migrationsFolder: "./drizzle" });
  sqlite.close();
  await writeFile(
    join(directory, "api.json"),
    JSON.stringify(definition("api", "apiKey")),
  );
  await writeFile(
    join(directory, "oauth.json"),
    JSON.stringify(definition("oauth", "oauth2")),
  );
  process.env.WARDEN_APP_DEFINITIONS_DIR = directory;
  process.env.DATABASE_URL = database;
  process.env.WARDEN_ENCRYPTION_KEY = "07".repeat(32);
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true })),
  );
  if (originalDefinitions === undefined)
    delete process.env.WARDEN_APP_DEFINITIONS_DIR;
  else process.env.WARDEN_APP_DEFINITIONS_DIR = originalDefinitions;
  if (originalDatabase === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabase;
  if (originalKey === undefined) delete process.env.WARDEN_ENCRYPTION_KEY;
  else process.env.WARDEN_ENCRYPTION_KEY = originalKey;
});

describe("app catalog", () => {
  // An app that signs in with nothing has nothing to connect: "not connected"
  // would be false, and so would "connected".
  it("reports an app with no sign-in as not requiring one", async () => {
    await setup();
    const directory = process.env.WARDEN_APP_DEFINITIONS_DIR!;
    await writeFile(
      join(directory, "open.json"),
      JSON.stringify({
        ...definition("open", "apiKey"),
        authentication: { type: "none" },
        tools: [
          {
            ...definition("open", "apiKey").tools[0],
            approval: "required",
          },
        ],
      }),
    );

    expect(
      (await listCatalogApps()).find((app) => app.id === "open"),
    ).toMatchObject({
      status: "not-required",
      approvalTools: ["open_list"],
    });
    expect(
      (await listCatalogApps()).find((app) => app.id === "open")
        ?.reconnectReason,
    ).toBeUndefined();
  });

  it("derives registered metadata and connection status without exposing a saved API key", async () => {
    await setup();

    expect(await listCatalogApps()).toEqual([
      expect.objectContaining({
        id: "api",
        metadata: {
          name: "api app",
          description: "api description",
          icon: "api-icon",
        },
        authentication: "apiKey",
        status: "disconnected",
      }),
      expect.objectContaining({ id: "oauth", status: "disconnected" }),
    ]);

    await saveApiKeyCredential("api", "saved-secret-value");
    const serialized = JSON.stringify(await listCatalogApps());
    expect(serialized).toContain('"status":"connected"');
    expect(serialized).not.toContain("saved-secret-value");

    await disconnectCatalogApp("api");
    expect(
      (await listCatalogApps()).find((app) => app.id === "api")?.status,
    ).toBe("disconnected");
  });

  // What the console needs in order to say a connection has stopped working.
  // Status alone cannot: an app whose refresh token the provider revoked keeps
  // its record and keeps reading "connected" while every call it serves
  // answers 401, which is exactly the state that went unnoticed.
  async function connectOAuth(credentials: CredentialSet): Promise<void> {
    const connection = openDatabase();
    try {
      new CredentialService(
        new CredentialRepository(connection.database),
      ).store("oauth", credentials);
    } finally {
      connection.close();
    }
  }

  async function oauthApp() {
    return (await listCatalogApps()).find((app) => app.id === "oauth")!;
  }

  it("says nothing is owed while a token is merely expired and refreshable", async () => {
    await setup();
    await connectOAuth({
      type: "oauth2",
      accessToken: "stale",
      refreshToken: "usable",
      expiresAt: Date.now() - 60_000,
    });

    // Expired is the ordinary case, not a problem: the next call refreshes it
    // silently. Flagging this would train the operator to ignore the flag.
    expect(await oauthApp()).toMatchObject({
      status: "connected",
      reconnectReason: undefined,
    });
  });

  it("reports an expired token with nothing to refresh from before any call fails", async () => {
    await setup();
    await connectOAuth({
      type: "oauth2",
      accessToken: "stale",
      expiresAt: Date.now() - 60_000,
    });

    // Derived from the record rather than waiting to be discovered: a provider
    // that issued no refresh token leaves a connection that is dead the moment
    // the hour is up, and the console can see that without anyone calling it.
    const app = await oauthApp();
    expect(app.status).toBe("connected");
    expect(app.reconnectReason).toMatch(/no refresh token/iu);
  });

  it("reports a refusal the provider recorded, without breaking the connection", async () => {
    await setup();
    await connectOAuth({
      type: "oauth2",
      accessToken: "stale-access-secret",
      refreshToken: "stale-refresh-secret",
      expiresAt: Date.now() - 60_000,
    });
    const connection = openDatabase();
    try {
      new CredentialService(
        new CredentialRepository(connection.database),
      ).markRefreshFailed(
        "oauth",
        "OAuth reconnection is required: Token has been expired or revoked.",
      );
    } finally {
      connection.close();
    }

    const app = await oauthApp();
    // Still connected — the record is there and its tools stay dispatchable, so
    // a call returns a legible authentication error rather than vanishing.
    expect(app.status).toBe("connected");
    expect(app.reconnectReason).toMatch(/expired or revoked/iu);
    // And the reason travels without the credential it was recorded against.
    expect(JSON.stringify(app)).not.toContain("secret");
  });
});
