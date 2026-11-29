import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema";
import { CredentialRepository } from "../credentials/repository";
import { CredentialService } from "../credentials/service";
import { loadAppRegistry } from "../apps";
import { loadConnectedRegistry } from "../mcp/execute-tool";
import { DefinitionIntegration } from "./definition";

// A credential is a credential, whatever its shape.
//
// Before this, `loadConnectedRegistry` registered an app only when its auth
// type was oauth2, and the executor refused any credential that was not an
// OAuth access token. A token app therefore appeared in the catalog, accepted
// a key, reported "connected" — and exposed no tools, forever, with no error
// anywhere. These tests exist because that failure was silent: nothing threw,
// nothing logged, and the dashboard showed a green light on a dead path.

const ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const directories: string[] = [];

async function appsDirectory(...definitions: unknown[]): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "warden-token-auth-"));
  directories.push(path);
  await Promise.all(
    definitions.map((definition, index) =>
      writeFile(
        join(path, `app-${index}.json`),
        JSON.stringify(definition),
        "utf8",
      ),
    ),
  );
  return path;
}

function bearerApp() {
  return {
    id: "gitea",
    metadata: {
      name: "Gitea",
      description: "Self-hosted git.",
      icon: "git",
      version: "1.0.0",
    },
    authentication: { type: "bearer" },
    tools: [
      {
        name: "gitea_read_file",
        description: "Read a file.",
        parameters: {},
        execution: {
          method: "GET",
          url: "https://git.invalid/api/v1/repos/o/r/contents/README.md",
          // Gitea's own scheme word, not "Bearer". This is exactly why the
          // secret is templated by the definition rather than injected by
          // Warden guessing a prefix.
          headers: { Authorization: "token {{auth}}" },
        },
      },
    ],
  };
}

function apiKeyApp(location: "header" | "query") {
  return {
    id: `keyed-${location}`,
    metadata: {
      name: `Keyed ${location}`,
      description: "Key-authenticated.",
      icon: "key",
      version: "1.0.0",
    },
    authentication: { type: "apiKey", location, name: "X-Api-Key" },
    tools: [
      {
        name: `keyed_${location}_list`,
        description: "List things.",
        parameters: {},
        execution: { method: "GET", url: "https://keyed.invalid/things" },
      },
    ],
  };
}

function noAuthApp() {
  return {
    id: "public",
    metadata: {
      name: "Public",
      description: "Needs nothing.",
      icon: "globe",
      version: "1.0.0",
    },
    authentication: { type: "none" },
    tools: [
      {
        name: "public_status",
        description: "Read public status.",
        parameters: {},
        execution: { method: "GET", url: "https://public.invalid/status" },
      },
    ],
  };
}

describe("credentials of every shape", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let previousKey: string | undefined;

  beforeEach(() => {
    previousKey = process.env.WARDEN_ENCRYPTION_KEY;
    process.env.WARDEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
  });

  afterEach(async () => {
    sqlite.close();
    if (previousKey === undefined) delete process.env.WARDEN_ENCRYPTION_KEY;
    else process.env.WARDEN_ENCRYPTION_KEY = previousKey;
    await Promise.all(
      directories.splice(0).map((path) => rm(path, { recursive: true })),
    );
  });

  const connect = (appId: string, token: string) =>
    new CredentialService(new CredentialRepository(database)).store(appId, {
      type: "token",
      token,
    });

  async function integrationFor(appId: string, path: string) {
    const { registry } = await loadAppRegistry(path);
    const app = registry.getApp(appId);
    if (!app) throw new Error(`missing app ${appId}`);
    return app;
  }

  it("exposes a connected bearer app, which the old oauth2-only filter muted", async () => {
    const path = await appsDirectory(bearerApp());
    expect(
      (await loadConnectedRegistry(database, path)).listTools(),
    ).toHaveLength(0);

    connect("gitea", "gitea-pat");

    const tools = (await loadConnectedRegistry(database, path)).listTools();
    expect(tools.map(({ tool }) => tool.name)).toEqual(["gitea_read_file"]);
  });

  it("sends the stored token using the scheme word the definition chose", async () => {
    const path = await appsDirectory(bearerApp());
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    const integration = new DefinitionIntegration(
      await integrationFor("gitea", path),
      { fetch: fetchSpy as unknown as typeof globalThis.fetch },
    );

    const result = await integration.execute(
      "gitea_read_file",
      {},
      {
        type: "token",
        token: "gitea-pat",
      },
    );

    expect(result.ok).toBe(true);
    const [, init] = fetchSpy.mock.calls[0]!;
    // "token gitea-pat", never "Bearer gitea-pat" — Warden does not guess.
    expect(init.headers.Authorization).toBe("token gitea-pat");
  });

  it("injects an api key into the header the definition declares", async () => {
    const path = await appsDirectory(apiKeyApp("header"));
    const fetchSpy = vi.fn().mockResolvedValue(new Response("{}"));
    const integration = new DefinitionIntegration(
      await integrationFor("keyed-header", path),
      { fetch: fetchSpy as unknown as typeof globalThis.fetch },
    );

    await integration.execute(
      "keyed_header_list",
      {},
      {
        type: "token",
        token: "secret-key",
      },
    );

    // The definition templates nothing: the schema said where the key goes, so
    // the secret never has to appear in the definition file at all.
    const [, init] = fetchSpy.mock.calls[0]!;
    expect(init.headers["X-Api-Key"]).toBe("secret-key");
  });

  it("injects an api key into the query string when that is where it belongs", async () => {
    const path = await appsDirectory(apiKeyApp("query"));
    const fetchSpy = vi.fn().mockResolvedValue(new Response("{}"));
    const integration = new DefinitionIntegration(
      await integrationFor("keyed-query", path),
      { fetch: fetchSpy as unknown as typeof globalThis.fetch },
    );

    await integration.execute(
      "keyed_query_list",
      {},
      {
        type: "token",
        token: "secret-key",
      },
    );

    const [url] = fetchSpy.mock.calls[0]!;
    expect(new URL(String(url)).searchParams.get("X-Api-Key")).toBe(
      "secret-key",
    );
  });

  it("refuses to call out when no credential is stored, and names the app", async () => {
    const path = await appsDirectory(bearerApp());
    const fetchSpy = vi.fn();
    const integration = new DefinitionIntegration(
      await integrationFor("gitea", path),
      { fetch: fetchSpy as unknown as typeof globalThis.fetch },
    );

    const result = await integration.execute("gitea_read_file", {}, null);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "authentication_error" },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    if (!result.ok) expect(result.error.message).toContain("gitea");
  });

  it("exposes an app that declares it needs no credential", async () => {
    const path = await appsDirectory(noAuthApp());

    // Nothing is stored and nothing needs to be. Left to the old rule this app
    // would have been permanently invisible for want of a credential it never
    // asked for — the same silent dead end, wearing a different hat.
    const tools = (await loadConnectedRegistry(database, path)).listTools();
    expect(tools.map(({ tool }) => tool.name)).toEqual(["public_status"]);
  });

  it("keeps the secret out of the app definition the registry exposes", async () => {
    const path = await appsDirectory(bearerApp());
    connect("gitea", "gitea-pat");

    const { registry } = await loadAppRegistry(path);
    expect(JSON.stringify(registry.getApp("gitea"))).not.toContain("gitea-pat");
  });
});
