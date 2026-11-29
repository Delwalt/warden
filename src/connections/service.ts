import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { AppRegistry, RegisteredApp } from "../apps";
import { isAllowedRequestUrl } from "../apps/schema";
import { denyPendingForConnection } from "../approvals/repository";
import { CredentialRepository } from "../credentials/repository";
import { CredentialService, type CredentialSet } from "../credentials/service";
import {
  agentAppGrants,
  appSeeds,
  connections,
  policies,
  rateLimitCounters,
  type Connection,
} from "../db/schema";
import * as schema from "../db/schema";
import { DefinitionIntegration } from "../integrations/definition";
import type { IntegrationCredentials } from "../integrations/types";
import {
  defaultSlugOf,
  maxSlugLength,
  toolNamesFor,
  toolPrefixOf,
} from "./naming";
import { findConnection, listConnections } from "./repository";

type ConnectionDatabase = BetterSQLite3Database<typeof schema>;

const SLUG_PATTERN = /^[a-z][a-z0-9_]*$/u;

export class ConnectionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly field?: "name" | "slug" | "settings" | "token",
  ) {
    super(message);
    this.name = "ConnectionError";
  }
}

function connectionTools(apps: AppRegistry, connection: Connection): string[] {
  const app = apps.getApp(connection.appId);
  return app ? toolNamesFor(app, connection.slug) : [];
}

export function slugProblem(
  database: ConnectionDatabase,
  apps: AppRegistry,
  app: RegisteredApp,
  slug: string,
): string | null {
  if (!SLUG_PATTERN.test(slug))
    return "Use lowercase letters, numbers and underscores, starting with a letter.";
  const limit = maxSlugLength(app);
  if (slug.length > limit)
    return `Keep it to ${limit} characters, so every ${app.metadata.name} tool name fits what agents accept.`;
  if (findConnection(database, slug))
    return "Another connection already uses this ID.";
  if (!toolPrefixOf(app) && slug !== defaultSlugOf(app))
    return `${app.metadata.name} cannot have a second connection: its tool names share no prefix to replace.`;
  const taken = new Set<string>();
  for (const definition of apps.listApps())
    for (const tool of definition.tools) taken.add(tool.name);
  for (const connection of listConnections(database))
    for (const name of connectionTools(apps, connection)) taken.add(name);
  const clash = toolNamesFor(app, slug).find((name) => taken.has(name));
  if (clash && slug !== defaultSlugOf(app))
    return `It would name a tool ${clash}, which already exists.`;
  return null;
}

function cleanSettings(
  app: RegisteredApp,
  settings: Record<string, unknown> = {},
): Record<string, string> {
  const fields = app.connection?.fields ?? {};
  const clean: Record<string, string> = {};
  for (const [name, field] of Object.entries(fields)) {
    const raw = settings[name];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "string")
      throw new ConnectionError(
        `${field.label} must be text.`,
        400,
        "settings",
      );
    const value = raw.trim().replace(/\/+$/u, "");
    if (!isAllowedRequestUrl(value))
      throw new ConnectionError(
        `${field.label} must be an https address, or http on your private network.`,
        400,
        "settings",
      );
    if (value !== field.default.replace(/\/+$/u, "")) clean[name] = value;
  }
  return clean;
}

export interface Identity {
  account: string;
  accountKey: string;
}

// An unreachable provider is not a refusal: save without an account.
export async function identify(
  app: RegisteredApp,
  slug: string,
  config: Record<string, string>,
  credential: IntegrationCredentials,
  fetch?: typeof globalThis.fetch,
): Promise<Identity | null> {
  const integration = new DefinitionIntegration(app, {
    connection: { slug, config },
    ...(fetch ? { fetch } : {}),
  });
  const result = await integration.identify(credential);
  if (!result) return null;
  if (result.ok)
    return { account: result.data.show, accountKey: result.data.key };
  const refused = /HTTP 40[13]/u.test(result.error.message);
  if (refused)
    throw new ConnectionError(
      `${app.metadata.name} refused this sign-in: ${result.error.message}`,
      400,
      "token",
    );
  return null;
}

function sameAccount(
  database: ConnectionDatabase,
  appId: string,
  accountKey: string,
  except?: string,
): Connection | null {
  return (
    listConnections(database).find(
      (connection) =>
        connection.appId === appId &&
        connection.accountKey === accountKey &&
        connection.slug !== except,
    ) ?? null
  );
}

function duplicateMessage(app: RegisteredApp, existing: Connection): string {
  return `This is the same account as ${existing.name}${
    existing.account ? ` (${existing.account})` : ""
  }. Each ${app.metadata.name} account can be added once.`;
}

export interface NewConnection {
  appId: string;
  name: string;
  slug: string;
  settings?: Record<string, unknown>;
}

export interface ConnectionContext {
  database: ConnectionDatabase;
  apps: AppRegistry;
  credentials?: CredentialService;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
}

function credentialsFor(context: ConnectionContext): CredentialService {
  return (
    context.credentials ??
    new CredentialService(new CredentialRepository(context.database))
  );
}

export function checkNewConnection(
  context: ConnectionContext,
  input: NewConnection,
): {
  app: RegisteredApp;
  name: string;
  slug: string;
  config: Record<string, string>;
} {
  const app = context.apps.getApp(input.appId);
  if (!app) throw new ConnectionError("That app is not in the catalog.", 404);
  const name = input.name.trim();
  if (name.length === 0 || name.length > 60)
    throw new ConnectionError(
      "Give it a name of up to 60 characters.",
      400,
      "name",
    );
  if (
    listConnections(context.database).some(
      (connection) => connection.name.toLowerCase() === name.toLowerCase(),
    )
  )
    throw new ConnectionError(
      "Another connection already has this name.",
      400,
      "name",
    );
  const slug = input.slug.trim();
  const problem = slugProblem(context.database, context.apps, app, slug);
  if (problem) throw new ConnectionError(problem, 400, "slug");
  return { app, name, slug, config: cleanSettings(app, input.settings) };
}

export async function createConnection(
  context: ConnectionContext,
  input: NewConnection,
  credential: CredentialSet | null,
): Promise<Connection> {
  const { app, name, slug, config } = checkNewConnection(context, input);
  if (app.authentication.type !== "none" && !credential)
    throw new ConnectionError(
      `${app.metadata.name} needs a sign-in.`,
      400,
      "token",
    );

  const identity = credential
    ? await identify(
        app,
        slug,
        config,
        integrationCredentialOf(credential),
        context.fetch,
      )
    : null;
  if (identity) {
    const existing = sameAccount(context.database, app.id, identity.accountKey);
    if (existing)
      throw new ConnectionError(duplicateMessage(app, existing), 409, "token");
  }

  const now = (context.now ?? (() => new Date()))();
  try {
    return context.database.transaction(() => {
      const created = context.database
        .insert(connections)
        .values({
          slug,
          appId: app.id,
          name,
          config,
          account: identity?.account ?? null,
          accountKey: identity?.accountKey ?? null,
          createdAt: now,
        })
        .returning()
        .get();
      if (credential) credentialsFor(context).store(slug, credential);
      return created;
    });
  } catch (cause) {
    // Two racing adds of one account: the unique index stops the second.
    if (String(cause).includes("connections_app_account_unique")) {
      const existing = sameAccount(
        context.database,
        app.id,
        identity!.accountKey,
      );
      throw new ConnectionError(
        existing
          ? duplicateMessage(app, existing)
          : "This account was added a moment ago.",
        409,
        "token",
      );
    }
    throw cause;
  }
}

function integrationCredentialOf(
  credential: CredentialSet,
): IntegrationCredentials {
  if (credential.type === "apiKey")
    return { type: "token", token: credential.key };
  return credential;
}

function requireConnection(
  context: ConnectionContext,
  slug: string,
): { connection: Connection; app: RegisteredApp } {
  const connection = findConnection(context.database, slug);
  if (!connection) throw new ConnectionError("That connection is gone.", 404);
  const app = context.apps.getApp(connection.appId);
  if (!app)
    throw new ConnectionError(
      "This connection's app is no longer in the catalog.",
      404,
    );
  return { connection, app };
}

export function renameConnection(
  context: ConnectionContext,
  slug: string,
  name: string,
): Connection {
  requireConnection(context, slug);
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 60)
    throw new ConnectionError(
      "Give it a name of up to 60 characters.",
      400,
      "name",
    );
  if (
    listConnections(context.database).some(
      (other) =>
        other.slug !== slug &&
        other.name.toLowerCase() === trimmed.toLowerCase(),
    )
  )
    throw new ConnectionError(
      "Another connection already has this name.",
      400,
      "name",
    );
  return context.database
    .update(connections)
    .set({ name: trimmed })
    .where(eq(connections.slug, slug))
    .returning()
    .get();
}

export function updateSettings(
  context: ConnectionContext,
  slug: string,
  settings: Record<string, unknown>,
): Connection {
  const { app } = requireConnection(context, slug);
  return context.database
    .update(connections)
    .set({ config: cleanSettings(app, settings) })
    .where(eq(connections.slug, slug))
    .returning()
    .get();
}

export type ReplaceOutcome =
  | { status: "saved"; connection: Connection }
  | {
      status: "different-account";
      account: string;
      previous: string | null;
    };

// Grants and rules were written for the old account; only a person may move them.
export async function replaceCredential(
  context: ConnectionContext,
  slug: string,
  credential: CredentialSet,
  options: { acceptDifferentAccount?: boolean } = {},
): Promise<ReplaceOutcome> {
  const { connection, app } = requireConnection(context, slug);
  const identity = await identify(
    app,
    slug,
    connection.config,
    integrationCredentialOf(credential),
    context.fetch,
  );
  const changed =
    identity !== null &&
    connection.accountKey !== null &&
    identity.accountKey !== connection.accountKey;
  if (changed && !options.acceptDifferentAccount)
    return {
      status: "different-account",
      account: identity.account,
      previous: connection.account,
    };
  if (identity) {
    const existing = sameAccount(
      context.database,
      app.id,
      identity.accountKey,
      slug,
    );
    if (existing)
      throw new ConnectionError(duplicateMessage(app, existing), 409, "token");
  }
  const updated = context.database.transaction(() => {
    credentialsFor(context).store(slug, credential);
    if (changed)
      denyPendingForConnection(
        context.database,
        { slug, tools: toolNamesFor(app, slug) },
        "The connection now signs in as a different account, so this was not run.",
      );
    return context.database
      .update(connections)
      .set(
        identity
          ? { account: identity.account, accountKey: identity.accountKey }
          : {},
      )
      .where(eq(connections.slug, slug))
      .returning()
      .get();
  });
  return { status: "saved", connection: updated ?? connection };
}

export function removeConnection(
  context: ConnectionContext,
  slug: string,
): void {
  const { connection, app } = requireConnection(context, slug);
  const tools = toolNamesFor(app, slug);
  const first = slug === defaultSlugOf(app);
  const now = (context.now ?? (() => new Date()))();
  context.database.transaction(() => {
    denyPendingForConnection(
      context.database,
      { slug, tools },
      "The connection was removed, so this was not run.",
      now,
    );
    context.database
      .delete(agentAppGrants)
      .where(
        first
          ? inArray(agentAppGrants.appId, [slug, app.id])
          : eq(agentAppGrants.appId, slug),
      )
      .run();
    // Wildcards without a connection may cover other apps, so they stay.
    context.database
      .delete(policies)
      .where(
        first && tools.length
          ? or(
              eq(policies.connection, slug),
              and(
                isNull(policies.connection),
                inArray(policies.toolPattern, tools),
              ),
            )
          : eq(policies.connection, slug),
      )
      .run();
    if (tools.length)
      context.database
        .delete(rateLimitCounters)
        .where(inArray(rateLimitCounters.tool, tools))
        .run();
    credentialsFor(context).delete(slug);
    context.database
      .delete(connections)
      .where(eq(connections.id, connection.id))
      .run();
    // An app that signs in with nothing must not come straight back.
    if (app.authentication.type === "none")
      context.database
        .insert(appSeeds)
        .values({ appId: app.id, seededAt: now })
        .onConflictDoNothing()
        .run();
  });
}
