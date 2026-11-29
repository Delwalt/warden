import { createHash, randomBytes } from "node:crypto";
import { guardedFetch } from "../lib/egress";
import { z } from "zod";
import type { AppDefinition, AppRegistry, RegisteredApp } from "../apps";
import { defaultSlugOf } from "../connections/naming";
import type { CredentialSet, CredentialService } from "../credentials/service";

const tokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.coerce.number().positive().optional(),
    token_type: z.string().min(1).optional(),
    scope: z.string().optional(),
    id_token: z.string().min(1).optional(),
  })
  .passthrough();

export type OAuthErrorCode =
  | "invalid_request"
  | "invalid_state"
  | "authorization_denied"
  | "configuration_error"
  | "exchange_failed"
  | "persistence_failed"
  | "reconnect_required";

export class OAuthFlowError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "OAuthFlowError";
  }
}

export interface OAuthTarget {
  appId: string;
  slug: string;
  /** A new connection is created only once the provider says yes, so an abandoned sign-in leaves nothing behind. */
  intent?:
    | { kind: "create"; name: string; settings: Record<string, string> }
    | { kind: "reconnect" };
  pkceVerifier?: string;
}

interface PendingState extends OAuthTarget {
  expiresAt: number;
}

export interface OAuthStateStore {
  issue(target: OAuthTarget, expiresAt: number): string;
  consume(state: string, now: number): OAuthTarget | null;
}

export class MemoryOAuthStateStore implements OAuthStateStore {
  private readonly pending = new Map<string, PendingState>();

  issue(target: OAuthTarget, expiresAt: number): string {
    const state = randomBytes(32).toString("base64url");
    this.pending.set(state, { ...target, expiresAt });
    return state;
  }

  consume(state: string, now: number): OAuthTarget | null {
    // Delete before any asynchronous exchange so success and every failure are
    // equally one-shot; moving this later would permit callback replay races.
    const pending = this.pending.get(state);
    this.pending.delete(state);
    if (!pending || pending.expiresAt <= now) return null;
    return {
      appId: pending.appId,
      slug: pending.slug,
      ...(pending.intent ? { intent: pending.intent } : {}),
      ...(pending.pkceVerifier ? { pkceVerifier: pending.pkceVerifier } : {}),
    };
  }
}

interface OAuthFlowOptions {
  registry: AppRegistry;
  credentials: CredentialService;
  stateStore?: OAuthStateStore;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  stateTtlMs?: number;
}

export type OAuthAuthentication = Extract<
  AppDefinition["authentication"],
  { type: "oauth2" }
>;
type OAuthApp = RegisteredApp & { authentication: OAuthAuthentication };

function oauthApp(registry: AppRegistry, appId: string): OAuthApp {
  const app = registry.getApp(appId);
  if (!app || app.authentication.type !== "oauth2") {
    throw new OAuthFlowError(
      "invalid_request",
      "OAuth app was not found.",
      404,
    );
  }
  return app as OAuthApp;
}

// A sibling key, not a field on the app's record: `credentials.status()` gates
// every tool call, and a pasted client id must not make an app read as connected.
export function oauthClientKey(appId: string): string {
  return `${appId}:oauth-client`;
}

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

// RFC 6749 §2.3.1: each half is form-encoded before joining, so a ":" in the secret survives.
export function clientAuthentication(
  auth: OAuthAuthentication,
  client: OAuthClient,
): { headers: Record<string, string>; body: Record<string, string> } {
  if (auth.tokenEndpointAuth === "client_secret_basic") {
    const form = (value: string) =>
      new URLSearchParams({ v: value }).toString().slice(2);
    const pair = `${form(client.clientId)}:${form(client.clientSecret)}`;
    return {
      headers: {
        authorization: `Basic ${Buffer.from(pair).toString("base64")}`,
      },
      body: { client_id: client.clientId },
    };
  }
  return {
    headers: {},
    body: { client_id: client.clientId, client_secret: client.clientSecret },
  };
}

export function loadOAuthClient(
  credentials: CredentialService,
  appId: string,
): OAuthClient | null {
  const stored = credentials.load(oauthClientKey(appId));
  if (stored?.type !== "oauth2") return null;
  const { clientId, clientSecret } = stored;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

const REFUSAL_LIMIT = 200;

async function refusalReason(response: Response): Promise<string | null> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const found = [record.error_description, record.error].find(
    (value): value is string =>
      typeof value === "string" && value.trim() !== "",
  );
  if (!found) return null;
  const text = found.trim().replace(/\s+/gu, " ");
  return text.length > REFUSAL_LIMIT
    ? `${text.slice(0, REFUSAL_LIMIT)}…`
    : text;
}

export class OAuthFlow {
  private readonly stateStore: OAuthStateStore;
  private readonly request: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly stateTtlMs: number;

  constructor(private readonly options: OAuthFlowOptions) {
    this.stateStore = options.stateStore ?? new MemoryOAuthStateStore();
    this.request = options.fetch ?? guardedFetch();
    this.now = options.now ?? Date.now;
    this.stateTtlMs = options.stateTtlMs ?? 10 * 60_000;
  }

  start(appId: string, slug?: string, intent?: OAuthTarget["intent"]): URL {
    const app = oauthApp(this.options.registry, appId);
    const auth = app.authentication;
    // Read before the state is issued: a missing client id must not leave a
    // pending state behind for a flow that could never have been completed.
    const { clientId } = this.client(app);
    const pkceVerifier = auth.pkce
      ? randomBytes(32).toString("base64url")
      : undefined;
    const state = this.stateStore.issue(
      {
        appId: app.id,
        slug: slug ?? defaultSlugOf(app),
        ...(intent ? { intent } : {}),
        ...(pkceVerifier ? { pkceVerifier } : {}),
      },
      this.now() + this.stateTtlMs,
    );
    const url = new URL(auth.authorizationUrl);
    // Definition parameters go first so the fixed ones below always win.
    for (const [name, value] of Object.entries(auth.authorizationParams)) {
      url.searchParams.set(name, value);
    }
    // Merged, never replaced: Google's `consent` is what gets a refresh token.
    if (auth.accountChooser) {
      const { param, value } = auth.accountChooser;
      const current = url.searchParams.get(param)?.split(" ") ?? [];
      if (!current.includes(value))
        url.searchParams.set(param, [...current, value].join(" ").trim());
    }
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", auth.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", auth.scopes.join(" "));
    url.searchParams.set("state", state);
    if (pkceVerifier) {
      url.searchParams.set(
        "code_challenge",
        createHash("sha256").update(pkceVerifier).digest("base64url"),
      );
      url.searchParams.set("code_challenge_method", "S256");
    }
    return url;
  }

  async callback(input: {
    state?: string;
    code?: string;
    error?: string;
  }): Promise<void> {
    const { target, credentials } = await this.exchange(input);
    try {
      this.options.credentials.store(target.slug, credentials);
    } catch {
      throw new OAuthFlowError(
        "persistence_failed",
        "OAuth credentials could not be saved.",
        500,
      );
    }
  }

  async exchange(input: {
    state?: string;
    code?: string;
    error?: string;
  }): Promise<{ target: OAuthTarget; credentials: CredentialSet }> {
    if (!input.state || !/^[A-Za-z0-9_-]{43}$/u.test(input.state)) {
      throw new OAuthFlowError("invalid_state", "OAuth state is invalid.");
    }
    const target = this.stateStore.consume(input.state, this.now());
    if (!target)
      throw new OAuthFlowError("invalid_state", "OAuth state is invalid.");
    if (input.error) {
      throw new OAuthFlowError(
        "authorization_denied",
        "OAuth authorization was denied.",
      );
    }
    if (!input.code) {
      throw new OAuthFlowError(
        "invalid_request",
        "Authorization code is missing.",
      );
    }
    const app = oauthApp(this.options.registry, target.appId);
    const credentials = await this.requestToken(app, {
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: app.authentication.redirectUri,
      ...(target.pkceVerifier ? { code_verifier: target.pkceVerifier } : {}),
    });
    delete target.pkceVerifier;
    return { target, credentials };
  }

  async credentialsForUse(
    appId: string,
    connectionSlug?: string,
  ): Promise<CredentialSet> {
    const slug =
      connectionSlug ?? defaultSlugOf(oauthApp(this.options.registry, appId));
    const stored = this.options.credentials.load(slug);
    if (!stored || stored.type !== "oauth2") {
      throw new OAuthFlowError(
        "reconnect_required",
        "OAuth reconnection is required.",
        401,
      );
    }
    if (stored.expiresAt === undefined || stored.expiresAt > this.now())
      return stored;
    if (!stored.refreshToken) {
      throw new OAuthFlowError(
        "reconnect_required",
        "OAuth reconnection is required: no refresh token was stored.",
        401,
      );
    }
    const app = oauthApp(this.options.registry, appId);
    let refreshed: CredentialSet;
    try {
      refreshed = await this.requestToken(
        app,
        {
          grant_type: "refresh_token",
          refresh_token: stored.refreshToken,
        },
        stored.refreshToken,
        "reconnect_required",
      );
    } catch (cause) {
      // Only a provider-owned refusal is recorded: a timeout must not demand a
      // manual reconnect that outlives the network hiccup.
      if (
        cause instanceof OAuthFlowError &&
        cause.code === "reconnect_required"
      )
        this.options.credentials.markRefreshFailed(slug, cause.message);
      throw cause;
    }
    try {
      this.options.credentials.replace(slug, refreshed);
    } catch {
      throw new OAuthFlowError(
        "persistence_failed",
        "OAuth credentials could not be saved.",
        500,
      );
    }
    return refreshed;
  }

  private client(app: OAuthApp): OAuthClient {
    const client = loadOAuthClient(this.options.credentials, app.id);
    if (!client) {
      throw new OAuthFlowError(
        "configuration_error",
        "OAuth client credentials have not been saved for this app.",
        503,
      );
    }
    return client;
  }

  private async requestToken(
    app: OAuthApp,
    grant: Record<string, string>,
    priorRefreshToken?: string,
    onRefusal: "exchange_failed" | "reconnect_required" = "exchange_failed",
  ): Promise<CredentialSet> {
    const auth = app.authentication;
    const client = clientAuthentication(auth, this.client(app));
    let response: Response;
    try {
      response = await this.request(auth.tokenUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
          ...client.headers,
        },
        body: new URLSearchParams({ ...grant, ...client.body }),
      });
    } catch {
      throw new OAuthFlowError(
        "exchange_failed",
        "OAuth token exchange failed.",
        502,
      );
    }
    // A 4xx refusal is a dead grant during refresh but just a failed attempt
    // mid-connect, so the caller classifies it.
    if (!response.ok) {
      const refused = response.status >= 400 && response.status < 500;
      const reason = await refusalReason(response);
      if (refused && onRefusal === "reconnect_required")
        throw new OAuthFlowError(
          "reconnect_required",
          `OAuth reconnection is required${reason ? `: ${reason}` : "."}`,
          401,
        );
      throw new OAuthFlowError(
        "exchange_failed",
        `OAuth token exchange failed${reason ? `: ${reason}` : "."}`,
        502,
      );
    }
    let parsed: z.infer<typeof tokenResponseSchema>;
    try {
      parsed = tokenResponseSchema.parse(await response.json());
    } catch {
      throw new OAuthFlowError(
        "exchange_failed",
        "OAuth token exchange returned an invalid response.",
        502,
      );
    }
    return {
      type: "oauth2",
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token ?? priorRefreshToken,
      expiresAt:
        parsed.expires_in === undefined
          ? undefined
          : this.now() + parsed.expires_in * 1000,
      tokenType: parsed.token_type,
      scope: parsed.scope,
      idToken: parsed.id_token,
    };
  }
}
