import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { appDefinitionDirectories } from "../apps/directories";
import { loadAppRegistry } from "../apps";
import { CredentialRepository } from "../credentials/repository";
import { CredentialService } from "../credentials/service";
import { listConnections, syncConnections } from "../connections/repository";
import { DefinitionIntegration } from "../integrations/definition";
import { IntegrationRegistry } from "../integrations/registry";
import type { IntegrationCredentials } from "../integrations/types";
import { OAuthFlow, OAuthFlowError } from "../oauth";
import * as schema from "../db/schema";

export type ToolDatabase = BetterSQLite3Database<typeof schema>;

export interface ToolExecution {
  outcome: "success" | "error";
  isError: boolean;
  payload: Record<string, unknown>;
}

export interface ExecuteToolOptions {
  // Test seam: credentials are stored as plaintext so suites need no real key.
  decryptCredentials?: (encrypted: string) => string;
}

/** The post-policy half of a tools/call, shared so the approve route runs the exact same path as live dispatch. */
export async function executeTool(
  database: ToolDatabase,
  registry: IntegrationRegistry,
  toolName: string,
  toolArguments: Record<string, unknown>,
  options: ExecuteToolOptions = {},
): Promise<ToolExecution> {
  let registered;
  try {
    registered = registry.resolveTool(toolName);
  } catch {
    return {
      outcome: "error",
      isError: true,
      payload: {
        status: "error",
        error: { code: "unknown_tool", message: "Unknown tool." },
      },
    };
  }

  const slug = registered.integration.type;
  const appId = registered.integration.appId ?? slug;
  const credentialService = new CredentialService(
    new CredentialRepository(database),
    options.decryptCredentials
      ? { encrypt: (value) => value, decrypt: options.decryptCredentials }
      : undefined,
  );

  let credentials: IntegrationCredentials | null;
  try {
    credentials = credentialService.loadIntegrationCredentials(slug);
  } catch {
    return {
      outcome: "error",
      isError: true,
      payload: {
        status: "error",
        error: {
          code: "authentication_error",
          message: "Integration credentials could not be loaded.",
        },
      },
    };
  }

  // Google tokens last an hour. The expiry check is only an early-out so valid
  // tokens skip a definitions read; credentialsForUse decides.
  if (
    credentials?.type === "oauth2" &&
    credentials.expiresAt !== undefined &&
    credentials.expiresAt <= Date.now()
  ) {
    try {
      const { registry: apps } = await loadAppRegistry(
        appDefinitionDirectories(),
      );
      const refreshed = await new OAuthFlow({
        registry: apps,
        credentials: credentialService,
      }).credentialsForUse(appId, slug);
      if (refreshed.type === "oauth2") credentials = refreshed;
    } catch (cause) {
      return {
        outcome: "error",
        isError: true,
        payload: {
          status: "error",
          error: {
            code: "authentication_error",
            message:
              cause instanceof OAuthFlowError
                ? `${appId}: ${cause.message}`
                : `The ${appId} access token expired and could not be refreshed.`,
          },
        },
      };
    }
  }

  const result = await registered.integration.execute(
    toolName,
    toolArguments,
    credentials,
  );
  if (!result.ok) {
    return {
      outcome: "error",
      isError: true,
      payload: { status: "error", error: result.error },
    };
  }

  return {
    outcome: "success",
    isError: false,
    payload: { status: "success", result: result.data },
  };
}

/** Rebuilt per request so a connect or disconnect takes effect on the next call with no restart. */
export async function loadConnectedRegistry(
  database: ToolDatabase,
  appDefinitionsDir: string | readonly string[] = appDefinitionDirectories(),
): Promise<IntegrationRegistry> {
  const registry = new IntegrationRegistry();
  const { registry: appRegistry } = await loadAppRegistry(appDefinitionsDir);
  const credentials = new CredentialService(new CredentialRepository(database));
  syncConnections(database, appRegistry.listApps());
  const all = listConnections(database);
  const perApp = new Map<string, number>();
  for (const { appId } of all) perApp.set(appId, (perApp.get(appId) ?? 0) + 1);
  for (const connection of all) {
    const app = appRegistry.getApp(connection.appId);
    if (!app) continue;
    const ready =
      app.authentication.type === "none" ||
      credentials.status(connection.slug) === "connected";
    if (!ready) continue;
    // A tool-name clash drops the later connection, not the whole registry.
    try {
      registry.register(
        new DefinitionIntegration(app, {
          connection: {
            slug: connection.slug,
            name: connection.name,
            config: connection.config,
            account: connection.account,
            labelTools: (perApp.get(connection.appId) ?? 0) > 1,
          },
        }),
      );
    } catch (cause) {
      console.error(
        `Connection ${connection.slug} was not exposed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }
  return registry;
}
