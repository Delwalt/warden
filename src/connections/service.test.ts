import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppRegistry, loadAppRegistry } from "../apps";
import { createApiKey } from "../agents/keys";
import {
  createPendingApproval,
  getApprovalStatus,
} from "../approvals/repository";
import { CredentialRepository } from "../credentials/repository";
import { CredentialService } from "../credentials/service";
import { agentAppGrants, policies, rateLimitCounters } from "../db/schema";
import * as schema from "../db/schema";
import { grantApp } from "../grants/repository";
import { loadConnectedRegistry } from "../mcp/execute-tool";
import { MemoryOAuthStateStore, OAuthFlow } from "../oauth/service";
import { suggestSlug, suggestSlugFrom } from "./naming";
import { answerHeldSignIn, completeSignIn } from "./oauth";
import { backfillAccounts } from "./runtime";
import { findConnection, listConnections, syncConnections } from "./repository";
import {
  ConnectionError,
  createConnection,
  removeConnection,
  replaceCredential,
  slugProblem,
  type ConnectionContext,
} from "./service";

const APPS = ["./apps", "./tests/fixtures/test-apps"];

function provider(
  accounts: Record<string, { login: string; id: number } | 401>,
) {
  const requests: { url: string; authorization: string | null }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization");
    requests.push({ url, authorization });
    if (url.endsWith("/revoke")) return new Response(null, { status: 200 });
    const token = authorization?.replace(/^(token|Bearer) /u, "") ?? "";
    if (url.includes("gmail/v1/users/me/profile"))
      return Response.json({ emailAddress: `${token}@example.com` });
    const answer = accounts[token];
    if (answer === 401 || answer === undefined)
      return Response.json({ message: "bad token" }, { status: 401 });
    return Response.json(answer);
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

describe("connections service", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let apps: AppRegistry;
  let context: ConnectionContext;
  let gitea: ReturnType<typeof provider>;
  const previousKey = process.env.WARDEN_ENCRYPTION_KEY;

  beforeEach(async () => {
    process.env.WARDEN_ENCRYPTION_KEY = "0b".repeat(32);
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    apps = (await loadAppRegistry(APPS)).registry;
    gitea = provider({
      home: { login: "octo", id: 1 },
      work: { login: "octo-work", id: 2 },
      bad: 401,
    });
    context = {
      database,
      apps,
      credentials: new CredentialService(new CredentialRepository(database)),
      fetch: gitea.fetch,
    };
    syncConnections(database, apps.listApps());
  });

  afterEach(() => {
    sqlite.close();
    if (previousKey === undefined) delete process.env.WARDEN_ENCRYPTION_KEY;
    else process.env.WARDEN_ENCRYPTION_KEY = previousKey;
  });

  const token = (value: string) => ({ type: "token" as const, token: value });

  it("adds a token connection and records who it signs in as", async () => {
    const created = await createConnection(
      context,
      { appId: "gitea", name: "Gitea", slug: "gitea" },
      token("home"),
    );
    expect(created).toMatchObject({
      slug: "gitea",
      account: "octo",
      accountKey: "1",
    });
    expect(gitea.requests[0]).toEqual({
      url: "https://gitea.com/api/v1/user",
      authorization: "token home",
    });
  });

  it("refuses a token the provider rejects, and saves nothing", async () => {
    await expect(
      createConnection(
        context,
        { appId: "gitea", name: "Gitea", slug: "gitea" },
        token("bad"),
      ),
    ).rejects.toMatchObject({ field: "token", status: 400 });
    expect(findConnection(database, "gitea")).toBeNull();
  });

  it("refuses the same account twice, naming the connection that has it", async () => {
    await createConnection(
      context,
      { appId: "gitea", name: "Gitea", slug: "gitea" },
      token("home"),
    );
    await expect(
      createConnection(
        context,
        { appId: "gitea", name: "Gitea again", slug: "gitea_again" },
        token("home"),
      ),
    ).rejects.toThrow("This is the same account as Gitea (octo)");
    await expect(
      createConnection(
        context,
        { appId: "gitea", name: "Gitea Work", slug: "gitea_work" },
        token("work"),
      ),
    ).resolves.toMatchObject({ slug: "gitea_work", account: "octo-work" });
  });

  it("checks a connection ID against the rules agents depend on", async () => {
    const gmail = apps.getApp("gmail")!;
    expect(slugProblem(database, apps, gmail, "Gmail-Office")).toMatch(
      /lowercase/u,
    );
    expect(slugProblem(database, apps, gmail, "gmail_office")).toBeNull();
    // Calendar's longest action is list_calendars: 64 - 13 - 1 - 14 = 36.
    const calendar = apps.getApp("google-calendar")!;
    expect(slugProblem(database, apps, calendar, "c".repeat(36))).toBeNull();
    expect(slugProblem(database, apps, calendar, "c".repeat(37))).toMatch(
      /36 characters/u,
    );
    expect(
      slugProblem(database, apps, apps.getApp("status-board")!, "status"),
    ).toMatch(/already uses/u);
    const tool = (name: string) => ({
      name,
      description: "d",
      parameters: {},
      execution: { method: "GET" as const, url: "https://t.test/" },
    });
    const meta = { name: "T", description: "d", icon: "i", version: "1" };
    const clashing = new AppRegistry([
      {
        id: "a",
        metadata: meta,
        authentication: { type: "none" },
        tools: [tool("a_x_y"), tool("a_z")],
      },
      {
        id: "b",
        metadata: meta,
        authentication: { type: "none" },
        tools: [tool("b_y"), tool("b_w")],
      },
    ]);
    expect(slugProblem(database, clashing, clashing.getApp("b")!, "a_x")).toBe(
      "It would name a tool a_x_y, which already exists.",
    );
  });

  it("suggests an ID from the name", () => {
    const gmail = apps.getApp("gmail")!;
    expect(suggestSlug(gmail, "Gmail Office")).toBe("gmail_office");
    expect(suggestSlug(gmail, "Work")).toBe("gmail_work");
    expect(suggestSlug(gmail, "Gmail")).toBe("gmail");
    const status = apps.getApp("status-board")!;
    expect(suggestSlug(status, "Status Lab")).toBe("status_lab");
    expect(suggestSlug(gmail, "Work Gmail")).toBe("gmail_work");
    expect(
      suggestSlugFrom(
        { defaultSlug: "gmail", name: "Gmail", maxSlugLength: 40 },
        "Gmail",
        new Set(["gmail", "gmail_2"]),
      ),
    ).toBe("gmail_3");
  });

  it("lists a second account's tools under its own names, each labelled", async () => {
    await createConnection(
      context,
      { appId: "gmail", name: "Gmail", slug: "gmail" },
      { type: "oauth2", accessToken: "personal" },
    );
    await createConnection(
      context,
      { appId: "gmail", name: "Gmail Office", slug: "gmail_office" },
      { type: "oauth2", accessToken: "office" },
    );
    expect(findConnection(database, "gmail_office")).toMatchObject({
      account: "office@example.com",
    });
    const registry = await loadConnectedRegistry(database, APPS);
    const tools = registry.listTools().map(({ tool }) => tool);
    expect(
      tools.find((tool) => tool.name === "gmail_search")?.description,
    ).toMatch(/^Gmail: /u);
    expect(
      tools.find((tool) => tool.name === "gmail_office_search"),
    ).toMatchObject({
      description: expect.stringMatching(/^Gmail Office: /u),
      _meta: expect.objectContaining({
        "warden/connection": "gmail_office",
        "warden/app": "gmail",
      }),
    });
  });

  it("sends a connection's calls to its own address, and only a safe one", async () => {
    const calls: string[] = [];
    context.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return Response.json({ login: "octo", id: 9 });
    }) as typeof globalThis.fetch;
    await createConnection(
      context,
      {
        appId: "gitea",
        name: "Gitea Lab",
        slug: "gitea_lab",
        settings: { baseUrl: "https://git.example.com/" },
      },
      token("lab"),
    );
    expect(calls).toEqual(["https://git.example.com/api/v1/user"]);
    expect(findConnection(database, "gitea_lab")?.config).toEqual({
      baseUrl: "https://git.example.com",
    });
    await expect(
      createConnection(
        context,
        {
          appId: "gitea",
          name: "Gitea Plain",
          slug: "gitea_plain",
          settings: { baseUrl: "http://git.example.com" },
        },
        token("plain"),
      ),
    ).rejects.toMatchObject({ field: "settings" });
  });

  it("removes a connection and everything about it, and keeps a no-sign-in app removed", async () => {
    await createConnection(
      context,
      { appId: "gitea", name: "Gitea", slug: "gitea" },
      token("home"),
    );
    const agent = createApiKey(database, "Courier");
    grantApp(database, agent.id, "gitea");
    grantApp(database, agent.id, "status");
    database
      .insert(policies)
      .values([
        {
          agentId: agent.id,
          toolPattern: "gitea_list_repos",
          decisionType: "allow",
          parameters: {},
        },
        {
          agentId: agent.id,
          toolPattern: "*",
          decisionType: "require-approval",
          parameters: {},
        },
      ])
      .run();
    database
      .insert(rateLimitCounters)
      .values({
        agentId: agent.id,
        tool: "gitea_list_repos",
        date: "2026-10-10",
        count: 3,
      })
      .run();
    const waiting = createPendingApproval(database, {
      agentId: agent.id,
      requestDetails: {
        tool: "gitea_merge_pull",
        arguments: {},
        app: "gitea",
        connection: "gitea",
      },
      createdAt: new Date(),
    });

    removeConnection(context, "gitea");
    removeConnection(context, "status");
    syncConnections(database, apps.listApps());

    expect(findConnection(database, "gitea")).toBeNull();
    expect(findConnection(database, "status")).toBeNull();
    expect(context.credentials!.load("gitea")).toBeNull();
    expect(database.select().from(agentAppGrants).all()).toEqual([]);
    expect(
      database
        .select()
        .from(policies)
        .all()
        .map((rule) => rule.toolPattern),
    ).toEqual(["*"]);
    expect(database.select().from(rateLimitCounters).all()).toEqual([]);
    expect(getApprovalStatus(database, waiting.id)).toMatchObject({
      status: "denied",
      reason: expect.stringContaining("removed"),
    });
  });

  it("asks before a new token makes a connection someone else", async () => {
    await createConnection(
      context,
      { appId: "gitea", name: "Gitea", slug: "gitea" },
      token("home"),
    );
    const agent = createApiKey(database, "Courier");
    const waiting = createPendingApproval(database, {
      agentId: agent.id,
      requestDetails: {
        tool: "gitea_merge_pull",
        arguments: {},
        connection: "gitea",
      },
      createdAt: new Date(),
    });

    await expect(
      replaceCredential(context, "gitea", token("work")),
    ).resolves.toEqual({
      status: "different-account",
      account: "octo-work",
      previous: "octo",
    });
    expect(context.credentials!.load("gitea")).toMatchObject({ token: "home" });

    await replaceCredential(context, "gitea", token("work"), {
      acceptDifferentAccount: true,
    });
    expect(findConnection(database, "gitea")).toMatchObject({
      account: "octo-work",
    });
    expect(getApprovalStatus(database, waiting.id)).toMatchObject({
      status: "denied",
    });
  });

  it("holds a reconnect that signed in as someone else, and revokes it on Keep", async () => {
    const google = provider({});
    context.fetch = google.fetch;
    await createConnection(
      context,
      { appId: "gmail", name: "Gmail", slug: "gmail" },
      { type: "oauth2", accessToken: "personal" },
    );
    const outcome = await completeSignIn(
      context,
      { appId: "gmail", slug: "gmail", intent: { kind: "reconnect" } },
      { type: "oauth2", accessToken: "office", refreshToken: "office-refresh" },
    );
    expect(outcome).toMatchObject({
      kind: "different-account",
      account: "office@example.com",
      previous: "personal@example.com",
    });
    expect(context.credentials!.load("gmail")).toMatchObject({
      accessToken: "personal",
    });

    if (outcome.kind !== "different-account") throw new Error();
    await expect(
      answerHeldSignIn(context, "gmail", outcome.pendingId, false),
    ).resolves.toBe("kept");
    expect(google.requests.at(-1)?.url).toBe(
      "https://oauth2.googleapis.com/revoke",
    );
    await expect(
      answerHeldSignIn(context, "gmail", outcome.pendingId, true),
    ).resolves.toBe("expired");
  });

  it("creates an OAuth connection only once the provider has said yes", async () => {
    context.fetch = provider({}).fetch;
    await expect(
      completeSignIn(
        context,
        {
          appId: "gmail",
          slug: "gmail_office",
          intent: { kind: "create", name: "Gmail Office", settings: {} },
        },
        { type: "oauth2", accessToken: "office" },
      ),
    ).resolves.toEqual({ kind: "connected", slug: "gmail_office" });
    expect(listConnections(database).map(({ slug }) => slug)).toContain(
      "gmail_office",
    );
  });

  it("asks Google to let the person choose the account, keeping consent", () => {
    const flow = new OAuthFlow({
      registry: apps,
      credentials: context.credentials!,
      stateStore: new MemoryOAuthStateStore(),
    });
    context.credentials!.store("gmail:oauth-client", {
      type: "oauth2",
      clientId: "id",
      clientSecret: "secret",
    });
    context.credentials!.store("slack:oauth-client", {
      type: "oauth2",
      clientId: "id",
      clientSecret: "secret",
    });
    expect(flow.start("gmail").searchParams.getAll("prompt")).toEqual([
      "consent select_account",
    ]);
    expect(flow.start("slack").searchParams.has("prompt")).toBe(false);
  });

  it("fills in the account of a connection made before accounts were asked for", async () => {
    context.credentials!.store("gitea", token("home"));
    syncConnections(database, apps.listApps());
    expect(findConnection(database, "gitea")?.account).toBeNull();

    await backfillAccounts(context);

    expect(findConnection(database, "gitea")).toMatchObject({
      account: "octo",
      accountKey: "1",
    });
  });

  it("names its errors for the field they are about", () => {
    expect(new ConnectionError("x", 400, "slug").field).toBe("slug");
  });
});
