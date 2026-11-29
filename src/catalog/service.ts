import { loadAppRegistry } from "@/apps";
import { appDefinitionDirectories } from "@/apps/directories";
import { CredentialRepository } from "@/credentials/repository";
import {
  CredentialService,
  type CredentialStatus,
} from "@/credentials/service";
import { openDatabase } from "@/db/client";
import { defaultSlugOf } from "@/connections/naming";
import { syncConnections } from "@/connections/repository";
import { loadOAuthClient, oauthClientKey } from "@/oauth/service";

// `not-required` is not a flavour of connected: an app that signs in with
// nothing has no connection to make, and is ready once its definition is on disk.
export type CatalogStatus = CredentialStatus | "not-required";

export interface CatalogApp {
  id: string;
  connection: string;
  metadata: { name: string; description: string; icon: string };
  authentication: "apiKey" | "oauth2" | "none" | "bearer";
  status: CatalogStatus;
  tools: string[];
  // Shown on the policy row, or "Allow" reads as a promise the engine will not keep.
  approvalTools: string[];
  // Only an oauth2 app can be unconfigured; other kinds are configured by pasting their secret.
  clientConfigured: boolean;
  // Shown because a callback mismatch is the most common reason a first connection fails.
  redirectUri?: string;
  // A revoked refresh token leaves an app `connected` but answering 401 on every call.
  reconnectReason?: string;
}

export async function catalogRegistry() {
  return loadAppRegistry(appDefinitionDirectories());
}

export async function listCatalogApps(): Promise<CatalogApp[]> {
  const { registry } = await catalogRegistry();
  const connection = openDatabase();
  try {
    const credentials = new CredentialService(
      new CredentialRepository(connection.database),
    );
    syncConnections(connection.database, registry.listApps());
    return registry.listApps().map((app) => ({
      id: app.id,
      connection: defaultSlugOf(app),
      metadata: {
        name: app.metadata.name,
        description: app.metadata.description,
        icon: app.metadata.icon,
      },
      authentication: app.authentication.type,
      status:
        app.authentication.type === "none"
          ? "not-required"
          : credentials.status(defaultSlugOf(app)),
      reconnectReason:
        app.authentication.type === "none"
          ? undefined
          : (credentials.reconnectReason(defaultSlugOf(app)) ?? undefined),
      tools: app.tools.map((tool) => tool.name),
      approvalTools: app.tools
        .filter((tool) => tool.approval === "required")
        .map((tool) => tool.name),
      clientConfigured:
        app.authentication.type !== "oauth2" ||
        loadOAuthClient(credentials, app.id) !== null,
      redirectUri:
        app.authentication.type === "oauth2"
          ? app.authentication.redirectUri
          : undefined,
    }));
  } finally {
    connection.close();
  }
}

export async function saveApiKeyCredential(
  appId: string,
  key: string,
): Promise<CredentialStatus> {
  const { registry } = await catalogRegistry();
  const app = registry.getApp(appId);
  const type = app?.authentication.type;
  if (!app || (type !== "apiKey" && type !== "bearer")) {
    throw new CatalogError("This app does not accept a token.", 404);
  }
  if (!key.trim()) throw new CatalogError("A token is required.", 400);

  const connection = openDatabase();
  try {
    syncConnections(connection.database, registry.listApps());
    new CredentialService(new CredentialRepository(connection.database)).store(
      defaultSlugOf(app),
      // `apiKey` is normalised to a token on load, so both share one contract.
      type === "bearer"
        ? { type: "token", token: key.trim() }
        : { type: "apiKey", key: key.trim() },
    );
    return "connected";
  } finally {
    connection.close();
  }
}

/** Saving again is how a rotated secret is taken up. It does not connect the app. */
export async function saveOAuthClient(
  appId: string,
  clientId: string,
  clientSecret: string,
): Promise<CredentialStatus> {
  const { registry } = await catalogRegistry();
  const app = registry.getApp(appId);
  if (!app || app.authentication.type !== "oauth2") {
    throw new CatalogError("This app does not use OAuth.", 404);
  }
  if (!clientId.trim() || !clientSecret.trim()) {
    throw new CatalogError("A client ID and client secret are required.", 400);
  }

  const connection = openDatabase();
  try {
    const credentials = new CredentialService(
      new CredentialRepository(connection.database),
    );
    credentials.store(oauthClientKey(appId), {
      type: "oauth2",
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim(),
    });
    return credentials.status(appId);
  } finally {
    connection.close();
  }
}

/** Keeps the client credentials, so revoking an account never means re-pasting a client id. */
export async function disconnectCatalogApp(appId: string): Promise<void> {
  const { registry } = await catalogRegistry();
  const app = registry.getApp(appId);
  if (!app) throw new CatalogError("App was not found.", 404);

  const connection = openDatabase();
  try {
    // Synced first so a credential still under the app id has moved to the slug.
    syncConnections(connection.database, registry.listApps());
    new CredentialService(new CredentialRepository(connection.database)).delete(
      defaultSlugOf(app),
    );
  } finally {
    connection.close();
  }
}

export class CatalogError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "CatalogError";
  }
}
