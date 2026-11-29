import { describe, expect, it, vi } from "vitest";
import { AppRegistry } from "../apps";
import type { AppDefinition } from "../apps/schema";
import type { CredentialSet, CredentialService } from "../credentials/service";
import { MemoryOAuthStateStore, OAuthFlow } from "./service";

const definitions: AppDefinition[] = [
  {
    id: "first",
    metadata: {
      name: "First",
      description: "First provider",
      icon: "circle",
      version: "1",
    },
    authentication: {
      type: "oauth2",
      authorizationUrl: "https://first.example/authorize",
      tokenUrl: "https://first.example/token",
      scopes: ["first.read", "first.write"],
      authorizationParams: {},
      redirectUri: "https://warden.example/api/oauth/callback/first",
      pkce: false,
      tokenEndpointAuth: "client_secret_post",
    },
    tools: [],
  },
  {
    id: "second",
    metadata: {
      name: "Second",
      description: "Second provider",
      icon: "circle",
      version: "1",
    },
    authentication: {
      type: "oauth2",
      authorizationUrl: "https://second.example/oauth",
      tokenUrl: "https://second.example/token",
      scopes: ["second.only"],
      authorizationParams: {},
      redirectUri: "https://warden.example/api/oauth/callback/second",
      pkce: false,
      tokenEndpointAuth: "client_secret_post",
    },
    tools: [],
  },
];

/**
 * The client credentials both providers are configured with, as the vault holds
 * them: under a key beside the app rather than inside its own record.
 */
function clientRows(): [string, CredentialSet][] {
  return [
    [
      "first:oauth-client",
      { type: "oauth2", clientId: "first-id", clientSecret: "first-secret" },
    ],
    [
      "second:oauth-client",
      { type: "oauth2", clientId: "second-id", clientSecret: "second-secret" },
    ],
  ];
}

function createFlow(
  options: {
    fetch?: typeof fetch;
    credentials?: CredentialService;
    now?: number;
  } = {},
) {
  const rows = new Map<string, CredentialSet>(clientRows());
  const credentials =
    options.credentials ??
    ({
      store: vi.fn((appId: string, value: CredentialSet) => {
        rows.set(appId, structuredClone(value));
      }),
      replace: vi.fn((appId: string, value: CredentialSet) => {
        rows.set(appId, structuredClone(value));
      }),
      load: vi.fn((appId: string) => {
        const row = rows.get(appId);
        return row ? structuredClone(row) : null;
      }),
      markRefreshFailed: vi.fn(),
    } as unknown as CredentialService);

  return {
    credentials,
    flow: new OAuthFlow({
      registry: new AppRegistry(definitions),
      credentials,
      fetch: options.fetch ?? vi.fn(),
      now: () => options.now ?? 10_000,
      stateStore: new MemoryOAuthStateStore(),
    }),
  };
}

describe("OAuth acceptance scenarios", () => {
  it("uses every authorization parameter exclusively from the selected definition", () => {
    const { flow } = createFlow();

    const first = flow.start("first");
    const second = flow.start("second");

    expect(first.toString()).not.toContain("second-id");
    expect(Object.fromEntries(first.searchParams)).toMatchObject({
      client_id: "first-id",
      redirect_uri: "https://warden.example/api/oauth/callback/first",
      response_type: "code",
      scope: "first.read first.write",
    });
    expect(Object.fromEntries(second.searchParams)).toMatchObject({
      client_id: "second-id",
      redirect_uri: "https://warden.example/api/oauth/callback/second",
      response_type: "code",
      scope: "second.only",
    });
    expect(first.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.searchParams.get("state")).not.toBe(
      first.searchParams.get("state"),
    );
  });

  it("does not leave usable credentials when vault persistence fails", async () => {
    // Configured, but the vault refuses the write. The client credentials still
    // read back — they were saved earlier — so the flow gets as far as trying.
    const configured = new Map(clientRows());
    const credentials = {
      store: vi.fn(() => {
        throw new Error("vault unavailable");
      }),
      replace: vi.fn(),
      load: vi.fn((appId: string) => configured.get(appId) ?? null),
    } as unknown as CredentialService;
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ access_token: "access-secret" }), {
        status: 200,
      }),
    );
    const { flow } = createFlow({ credentials, fetch: request });
    const state = flow.start("first").searchParams.get("state")!;

    await expect(
      flow.callback({ state, code: "code-secret" }),
    ).rejects.toThrow();
    expect(credentials.load("first")).toBeNull();
    await expect(
      flow.callback({ state, code: "code-secret" }),
    ).rejects.toMatchObject({
      code: "invalid_state",
    });
  });

  it("persists a rotated refresh token and rejects upstream refresh failures", async () => {
    const request = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: "fresh-access",
          refresh_token: "rotated-refresh",
          expires_in: 60,
        }),
        { status: 200 },
      ),
    );
    const { flow, credentials } = createFlow({ fetch: request, now: 10_000 });
    // Per key, not a blanket answer: the refresh needs the stale token record
    // and the client credentials that sign for it, and they are separate rows.
    const configured = new Map(clientRows());
    vi.mocked(credentials.load).mockImplementation((appId: string) =>
      appId === "first"
        ? {
            type: "oauth2",
            accessToken: "stale-access",
            refreshToken: "old-refresh",
            expiresAt: 9_000,
          }
        : (configured.get(appId) ?? null),
    );

    await expect(flow.credentialsForUse("first")).resolves.toMatchObject({
      accessToken: "fresh-access",
      refreshToken: "rotated-refresh",
      expiresAt: 70_000,
    });
    expect(credentials.replace).toHaveBeenCalledWith(
      "first",
      expect.objectContaining({ refreshToken: "rotated-refresh" }),
    );

    // A 401 on a *refresh* is the provider refusing the grant: revoked,
    // expired, consent withdrawn. No retry clears it, so it is reported as
    // reconnect_required and written down, which is what puts the standing
    // "needs you" against the app in the console. It used to report
    // exchange_failed — the same answer a dead socket gives — and that is
    // precisely why a dead Gmail connection looked like a passing one.
    request.mockResolvedValueOnce(
      new Response("secret upstream", { status: 401 }),
    );
    vi.mocked(credentials.replace).mockClear();
    await expect(flow.credentialsForUse("first")).rejects.toMatchObject({
      code: "reconnect_required",
    });
    expect(credentials.markRefreshFailed).toHaveBeenCalledWith(
      "first",
      expect.stringMatching(/reconnection is required/iu),
    );
    // The stale record is left exactly as it was: nothing was refreshed.
    expect(credentials.replace).not.toHaveBeenCalled();
  });

  it("treats a provider outage as transient and does not demand a reconnect", async () => {
    // The other half of the same decision, and the half that costs something
    // if it is wrong. Marking a 503 would turn one bad minute at Google into a
    // manual reconnect — and the console would keep demanding it long after
    // the outage passed, because nothing would clear the flag but a person.
    const request = vi
      .fn()
      .mockResolvedValue(new Response("upstream down", { status: 503 }));
    const { flow, credentials } = createFlow({ fetch: request, now: 10_000 });
    const configured = new Map(clientRows());
    vi.mocked(credentials.load).mockImplementation((appId: string) =>
      appId === "first"
        ? {
            type: "oauth2",
            accessToken: "stale-access",
            refreshToken: "old-refresh",
            expiresAt: 9_000,
          }
        : (configured.get(appId) ?? null),
    );

    await expect(flow.credentialsForUse("first")).rejects.toMatchObject({
      code: "exchange_failed",
    });
    expect(credentials.markRefreshFailed).not.toHaveBeenCalled();
    expect(credentials.replace).not.toHaveBeenCalled();
  });
});
