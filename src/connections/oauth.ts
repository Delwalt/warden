import { randomBytes } from "node:crypto";
import { guardedFetch } from "../lib/egress";
import type { CredentialSet } from "../credentials/service";
import {
  clientAuthentication,
  loadOAuthClient,
  type OAuthTarget,
} from "../oauth/service";
import {
  createConnection,
  replaceCredential,
  type ConnectionContext,
} from "./service";
import { findConnection } from "./repository";

export type SignInOutcome =
  | { kind: "connected"; slug: string }
  | {
      kind: "different-account";
      slug: string;
      pendingId: string;
      account: string;
      previous: string | null;
    };

interface HeldSignIn {
  appId: string;
  slug: string;
  credentials: CredentialSet;
  expiresAt: number;
}

// In memory like the OAuth state they arrived with: unanswered, they expire unstored.
const held = new Map<string, HeldSignIn>();
const HOLD_MS = 10 * 60_000;

function sweep(now: number): void {
  for (const [id, entry] of held) if (entry.expiresAt <= now) held.delete(id);
}

export async function completeSignIn(
  context: ConnectionContext,
  target: OAuthTarget,
  credentials: CredentialSet,
  now = Date.now(),
): Promise<SignInOutcome> {
  sweep(now);
  if (target.intent?.kind === "create") {
    const created = await createConnection(
      context,
      {
        appId: target.appId,
        name: target.intent.name,
        slug: target.slug,
        settings: target.intent.settings,
      },
      credentials,
    );
    return { kind: "connected", slug: created.slug };
  }

  // A reconnect, or a pre-connections sign-in that names only the app's first slug.
  if (!findConnection(context.database, target.slug)) {
    const app = context.apps.getApp(target.appId);
    const created = await createConnection(
      context,
      {
        appId: target.appId,
        name: app?.metadata.name ?? target.slug,
        slug: target.slug,
      },
      credentials,
    );
    return { kind: "connected", slug: created.slug };
  }

  const outcome = await replaceCredential(context, target.slug, credentials);
  if (outcome.status === "saved")
    return { kind: "connected", slug: target.slug };
  const pendingId = randomBytes(18).toString("base64url");
  held.set(pendingId, {
    appId: target.appId,
    slug: target.slug,
    credentials,
    expiresAt: now + HOLD_MS,
  });
  return {
    kind: "different-account",
    slug: target.slug,
    pendingId,
    account: outcome.account,
    previous: outcome.previous,
  };
}

export async function answerHeldSignIn(
  context: ConnectionContext,
  slug: string,
  pendingId: string,
  replace: boolean,
  now = Date.now(),
): Promise<"replaced" | "kept" | "expired"> {
  sweep(now);
  const entry = held.get(pendingId);
  held.delete(pendingId);
  if (!entry || entry.slug !== slug) return "expired";
  if (!replace) {
    await revoke(context, entry);
    return "kept";
  }
  await replaceCredential(context, slug, entry.credentials, {
    acceptDifferentAccount: true,
  });
  return "replaced";
}

/** Best effort: a refusal or outage leaves the tokens to lapse, as they would have anyway. */
async function revoke(
  context: ConnectionContext,
  entry: HeldSignIn,
): Promise<void> {
  const app = context.apps.getApp(entry.appId);
  const auth =
    app?.authentication.type === "oauth2" ? app.authentication : null;
  const credentials = entry.credentials;
  const token =
    credentials.type === "oauth2"
      ? (credentials.refreshToken ?? credentials.accessToken)
      : undefined;
  if (!auth?.revocationUrl || !token) return;
  const oauthClient =
    auth.tokenEndpointAuth === "client_secret_basic"
      ? loadOAuthClient(context.credentials!, entry.appId)
      : null;
  const client = oauthClient
    ? clientAuthentication(auth, oauthClient)
    : { headers: {}, body: {} };
  try {
    await (context.fetch ?? guardedFetch())(auth.revocationUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...client.headers,
      },
      body: new URLSearchParams({ token, ...client.body }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {}
}
