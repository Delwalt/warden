import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appDefinitionSchema, loadAppRegistry } from "../apps";
import { createApiKey } from "../agents/keys";
import { CredentialRepository } from "../credentials/repository";
import { CredentialService } from "../credentials/service";
import { connections, integrations } from "../db/schema";
import * as schema from "../db/schema";
import { grantApp } from "../grants/repository";
import { DefinitionIntegration } from "../integrations/definition";
import { loadConnectedRegistry } from "../mcp/execute-tool";
import { createMcpRequestHandler } from "../mcp/server";
import { createPolicyEngine } from "../policy/engine";
import { defaultSlugOf, toolNameFor, toolPrefixOf } from "./naming";
import { listConnections, syncConnections } from "./repository";

const APPS = ["./apps", "./tests/fixtures/test-apps"];

const DEFAULT_SLUGS: Record<string, string> = {
  gitea: "gitea",
  github: "github",
  gmail: "gmail",
  "google-calendar": "google_calendar",
  notes: "notes",
  relay: "relay",
  slack: "slack",
  "status-board": "status",
  x: "x",
};

describe("connection naming", () => {
  it("gives every real app the its expected first-connection slug", async () => {
    const { registry, errors } = await loadAppRegistry(APPS);
    expect(errors).toEqual([]);
    expect(
      Object.fromEntries(
        registry.listApps().map((app) => [app.id, defaultSlugOf(app)]),
      ),
    ).toEqual(DEFAULT_SLUGS);
  });

  it("keeps the first connection's tool names and renames a second's", async () => {
    const { registry } = await loadAppRegistry(APPS);
    const gmail = registry.getApp("gmail")!;
    expect(toolNameFor(gmail, "gmail", "gmail_search")).toBe("gmail_search");
    expect(toolNameFor(gmail, "gmail_office", "gmail_search")).toBe(
      "gmail_office_search",
    );
    const calendar = registry.getApp("google-calendar")!;
    expect(
      toolNameFor(calendar, "work_calendar", "google_calendar_list_events"),
    ).toBe("work_calendar_list_events");
  });

  it("derives a prefix from the tool names when none is declared", () => {
    const tools = (...names: string[]) =>
      names.map((name) => ({ name }) as never);
    expect(
      toolPrefixOf({
        tools: tools("preview_multi_alpha", "preview_multi_beta"),
      }),
    ).toBe("preview_multi_");
    expect(toolPrefixOf({ tools: tools("api_list") })).toBe("api_");
    expect(toolPrefixOf({ tools: tools("alpha", "beta") })).toBeNull();
    expect(toolPrefixOf({ tools: [] })).toBeNull();
  });

  it("refuses a declared prefix that a tool does not start with", () => {
    const parsed = appDefinitionSchema.safeParse({
      id: "odd",
      metadata: { name: "Odd", description: "d", icon: "i", version: "1" },
      toolPrefix: "odd_",
      authentication: { type: "none" },
      tools: [
        {
          name: "other_list",
          description: "List",
          parameters: {},
          execution: { method: "GET", url: "https://odd.test/list" },
        },
      ],
    });
    expect(parsed.success).toBe(false);
  });
});

describe("connections", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let credentials: CredentialService;
  const previousKey = process.env.WARDEN_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.WARDEN_ENCRYPTION_KEY = "09".repeat(32);
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    credentials = new CredentialService(new CredentialRepository(database));
  });

  afterEach(() => {
    sqlite.close();
    if (previousKey === undefined) delete process.env.WARDEN_ENCRYPTION_KEY;
    else process.env.WARDEN_ENCRYPTION_KEY = previousKey;
  });

  const oauth = {
    type: "oauth2" as const,
    accessToken: "access",
    refreshToken: "refresh",
  };

  it("turns stored credentials and no-sign-in apps into connections, and moves a key that changed", async () => {
    const { registry } = await loadAppRegistry(APPS);
    credentials.store("gmail", oauth);
    credentials.store("google-calendar", oauth);
    credentials.store("google-calendar:oauth-client", {
      type: "oauth2",
      clientId: "id",
      clientSecret: "secret",
    });
    credentials.store("gitea", { type: "token", token: "t" });

    syncConnections(database, registry.listApps());
    syncConnections(database, registry.listApps());

    expect(
      listConnections(database).map(({ slug, appId, name }) => ({
        slug,
        appId,
        name,
      })),
    ).toEqual(
      expect.arrayContaining([
        { slug: "gitea", appId: "gitea", name: "Gitea" },
        { slug: "gmail", appId: "gmail", name: "Gmail" },
        {
          slug: "google_calendar",
          appId: "google-calendar",
          name: "Google Calendar",
        },
        { slug: "status", appId: "status-board", name: "Status Board" },
        { slug: "relay", appId: "relay", name: "Relay" },
      ]),
    );
    expect(listConnections(database)).toHaveLength(5);

    const keys = database
      .select({ type: integrations.type })
      .from(integrations)
      .all()
      .map(({ type }) => type)
      .sort();
    expect(keys).toEqual([
      "gitea",
      "gmail",
      "google-calendar:oauth-client",
      "google_calendar",
    ]);
    expect(credentials.load("google_calendar")).toMatchObject(oauth);
  });

  it("lists exactly the same tools to an agent with today's grants", async () => {
    const { registry: apps } = await loadAppRegistry(APPS);
    credentials.store("gmail", oauth);
    credentials.store("google-calendar", oauth);
    credentials.store("gitea", { type: "token", token: "t" });
    const agent = createApiKey(database, "Courier");
    for (const app of ["gitea", "gmail", "google-calendar", "status-board"])
      grantApp(database, agent.id, app);

    const before = apps
      .listApps()
      .filter((app) =>
        ["gitea", "gmail", "google-calendar", "status-board"].includes(app.id),
      )
      .flatMap((app) => app.tools.map((tool) => tool.name))
      .sort();

    const handler = createMcpRequestHandler({
      database,
      registry: await loadConnectedRegistry(database, APPS),
      policyEngine: createPolicyEngine(database),
    });
    const response = await handler(
      new Request("http://warden.test/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${agent.plaintext}`,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
      }),
    );
    const listed = ((await response.json()).result.tools as { name: string }[])
      .map(({ name }) => name)
      .filter((name) => name !== "warden_wait_for_approval")
      .sort();

    expect(listed).toEqual(before);
  });

  it("runs a second connection of an app under its own tool names", async () => {
    const { registry } = await loadAppRegistry(APPS);
    const gmail = registry.getApp("gmail")!;
    const requests: string[] = [];
    const office = new DefinitionIntegration(gmail, {
      connection: { slug: "gmail_office" },
      fetch: async (url) => {
        requests.push(String(url));
        return Response.json({ labels: [] });
      },
    });

    expect(office.type).toBe("gmail_office");
    expect(office.appId).toBe("gmail");
    expect(office.grantAliases).toEqual([]);
    expect(office.getTools().map(({ name }) => name)).toContain(
      "gmail_office_list_labels",
    );
    const result = await office.execute(
      "gmail_office_list_labels",
      {},
      { type: "oauth2", accessToken: "office-token" },
    );
    expect(result.ok).toBe(true);
    expect(requests).toEqual([
      "https://gmail.googleapis.com/gmail/v1/users/me/labels",
    ]);
    expect((await office.execute("gmail_list_labels", {}, null)).ok).toBe(
      false,
    );
  });

  it("keeps a slug claimed by one app away from another", async () => {
    const { registry } = await loadAppRegistry(APPS);
    database
      .insert(connections)
      .values({
        slug: "gmail",
        appId: "someone-else",
        name: "Taken",
        createdAt: new Date(),
      })
      .run();
    credentials.store("gmail", oauth);

    syncConnections(database, registry.listApps());

    expect(
      listConnections(database).filter(({ slug }) => slug === "gmail"),
    ).toEqual([expect.objectContaining({ appId: "someone-else" })]);
  });
});
