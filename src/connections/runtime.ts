import type { AppRegistry, RegisteredApp } from "../apps";
import { isCustomApp } from "../apps/custom";
import { isReadOnly } from "../apps/schema";
import { catalogRegistry } from "../catalog/service";
import { CredentialRepository } from "../credentials/repository";
import { CredentialService } from "../credentials/service";
import { openDatabase } from "../db/client";
import type { Connection } from "../db/schema";
import { loadOAuthClient, OAuthFlow } from "../oauth/service";
import { connections as connectionsTable } from "../db/schema";
import { eq } from "drizzle-orm";
import {
  defaultSlugOf,
  maxSlugLength,
  toolNamesFor,
  toolPrefixOf,
} from "./naming";
import { listConnections, syncConnections } from "./repository";
import { ConnectionError, identify, type ConnectionContext } from "./service";

export async function withConnections<T>(
  operation: (context: ConnectionContext) => Promise<T> | T,
): Promise<T> {
  const { registry } = await catalogRegistry();
  const connection = openDatabase();
  try {
    syncConnections(connection.database, registry.listApps());
    return await operation({
      database: connection.database,
      apps: registry,
      credentials: new CredentialService(
        new CredentialRepository(connection.database),
      ),
    });
  } finally {
    connection.close();
  }
}

// Once per process, so a provider that is down is not asked on every load.
const asked = new Set<string>();

export async function backfillAccounts(
  context: ConnectionContext,
): Promise<void> {
  const pending = listConnections(context.database).filter(
    (connection) => connection.account === null && !asked.has(connection.slug),
  );
  await Promise.all(
    pending.map(async (connection) => {
      asked.add(connection.slug);
      const app = context.apps.getApp(connection.appId);
      const credentials = context.credentials!;
      if (!app?.identity || credentials.status(connection.slug) !== "connected")
        return;
      try {
        let stored = credentials.loadIntegrationCredentials(connection.slug);
        if (app.authentication.type === "oauth2") {
          // Refreshed first: an hour-old Google token would answer 401.
          const fresh = await new OAuthFlow({
            registry: context.apps,
            credentials,
          }).credentialsForUse(app.id, connection.slug);
          if (fresh.type === "oauth2") stored = fresh;
        }
        if (!stored) return;
        const identity = await Promise.race([
          identify(
            app,
            connection.slug,
            connection.config,
            stored,
            context.fetch,
          ),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
        ]);
        if (!identity) return;
        context.database
          .update(connectionsTable)
          .set({ account: identity.account, accountKey: identity.accountKey })
          .where(eq(connectionsTable.slug, connection.slug))
          .run();
      } catch {}
    }),
  );
}

export type ConnectionStatus = "connected" | "disconnected" | "not-required";

export interface ConnectionView {
  slug: string;
  appId: string;
  appName: string;
  name: string;
  account: string | null;
  status: ConnectionStatus;
  reconnectReason: string | null;
  authentication: RegisteredApp["authentication"]["type"];
  isFirst: boolean;
  tools: string[];
  settings: {
    name: string;
    label: string;
    help: string | null;
    default: string;
    value: string;
  }[];
  createdAt: string;
}

export interface AppToolView {
  name: string;
  action: string;
  description: string;
  readOnly: boolean;
  alwaysAsks: boolean;
}

export interface AppView {
  id: string;
  name: string;
  description: string;
  authentication: RegisteredApp["authentication"]["type"];
  clientConfigured: boolean;
  redirectUri: string | null;
  tools: AppToolView[];
  toolPrefix: string | null;
  defaultSlug: string;
  maxSlugLength: number;
  canHaveMore: boolean;
  settings: {
    name: string;
    label: string;
    help: string | null;
    default: string;
  }[];
  knowsAccounts: boolean;
  tokenHelp: { text: string | null; url: string | null } | null;
  cost: string | null;
  custom: boolean;
}

function settingsOf(app: RegisteredApp, connection?: Connection) {
  return Object.entries(app.connection?.fields ?? {}).map(([name, field]) => ({
    name,
    label: field.label,
    help: field.help ?? null,
    default: field.default,
    value: connection?.config[name] ?? field.default,
  }));
}

export function connectionView(
  context: ConnectionContext,
  connection: Connection,
): ConnectionView | null {
  const app = context.apps.getApp(connection.appId);
  if (!app) return null;
  const credentials = context.credentials!;
  const none = app.authentication.type === "none";
  return {
    slug: connection.slug,
    appId: app.id,
    appName: app.metadata.name,
    name: connection.name,
    account: connection.account,
    status: none ? "not-required" : credentials.status(connection.slug),
    reconnectReason: none ? null : credentials.reconnectReason(connection.slug),
    authentication: app.authentication.type,
    isFirst: connection.slug === defaultSlugOf(app),
    tools: toolNamesFor(app, connection.slug),
    settings: settingsOf(app, connection),
    createdAt: connection.createdAt.toISOString(),
  };
}

function tokenHelpOf(app: RegisteredApp): AppView["tokenHelp"] {
  const authentication = app.authentication;
  if (authentication.type !== "bearer" && authentication.type !== "apiKey")
    return null;
  if (!authentication.help && !authentication.helpUrl) return null;
  return {
    text: authentication.help ?? null,
    url: authentication.helpUrl ?? null,
  };
}

export function appView(
  context: ConnectionContext,
  app: RegisteredApp,
): AppView {
  const prefix = toolPrefixOf(app);
  return {
    id: app.id,
    name: app.metadata.name,
    description: app.metadata.description,
    authentication: app.authentication.type,
    clientConfigured:
      app.authentication.type !== "oauth2" ||
      loadOAuthClient(context.credentials!, app.id) !== null,
    redirectUri:
      app.authentication.type === "oauth2"
        ? app.authentication.redirectUri
        : null,
    tools: app.tools.map((tool) => ({
      name: tool.name,
      action: prefix ? tool.name.slice(prefix.length) : tool.name,
      description: tool.description,
      readOnly: isReadOnly(tool),
      alwaysAsks: tool.approval === "required",
    })),
    toolPrefix: prefix,
    defaultSlug: defaultSlugOf(app),
    maxSlugLength: maxSlugLength(app),
    canHaveMore: prefix !== null,
    settings: settingsOf(app),
    knowsAccounts: Boolean(app.identity),
    tokenHelp: tokenHelpOf(app),
    cost: app.metadata.cost ?? null,
    custom: isCustomApp(app.id),
  };
}

export function listViews(context: ConnectionContext): {
  connections: ConnectionView[];
  apps: AppView[];
} {
  return {
    connections: listConnections(context.database)
      .map((connection) => connectionView(context, connection))
      .filter((view): view is ConnectionView => view !== null),
    apps: context.apps
      .listApps()
      .map((app) => appView(context, app))
      .sort((left, right) => left.name.localeCompare(right.name)),
  };
}

export function connectionErrorResponse(error: unknown): Response {
  if (error instanceof ConnectionError)
    return Response.json(
      { error: error.message, ...(error.field ? { field: error.field } : {}) },
      { status: error.status },
    );
  console.error(error);
  return Response.json(
    { error: "That did not work. Nothing was changed." },
    { status: 500 },
  );
}

export type { AppRegistry };
