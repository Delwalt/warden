import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AppRegistry } from "../apps";
import type { AppDefinition } from "../apps/schema";
import type { CredentialSet, CredentialService } from "../credentials/service";
import { MemoryOAuthStateStore, OAuthFlow, OAuthFlowError } from "./service";

function definition(
  id: string,
  base: string,
  authorizationParams: Record<string, string> = {},
  client: { pkce?: boolean; basic?: boolean } = {},
): AppDefinition {
  return {
    id,
    metadata: {
      name: id,
      description: `${id} test app`,
      icon: "test-tube",
      version: "1",
    },
    authentication: {
      type: "oauth2",
      authorizationUrl: `${base}/authorize`,
      tokenUrl: `${base}/token`,
      scopes: [`${id}:read`, `${id}:write`],
      authorizationParams,
      redirectUri: `https://warden.test/api/oauth/${id}/callback`,
      pkce: client.pkce ?? false,
      tokenEndpointAuth: client.basic
        ? "client_secret_basic"
        : "client_secret_post",
    },
    tools: [
      {
        name: `${id}_list`,
        description: "list items",
        parameters: {},
        execution: { method: "GET", url: `${base}/items` },
      },
    ],
  };
}

function harness(options: { now?: number; fetch?: typeof fetch } = {}) {
  // Keyed by appId, because the flow now reads two records per app: the
  // account's tokens under `alpha`, and the client credentials that mint them
  // under `alpha:oauth-client`. A single-slot fake would let one answer both.
  const rows = new Map<string, CredentialSet>([
    [
      "alpha:oauth-client",
      {
        type: "oauth2",
        clientId: "alpha-client",
        clientSecret: "alpha-secret",
      },
    ],
    [
      "beta:oauth-client",
      { type: "oauth2", clientId: "beta-client", clientSecret: "beta-secret" },
    ],
    [
      "delta:oauth-client",
      { type: "oauth2", clientId: "delta client", clientSecret: "s3cret:%" },
    ],
  ]);
  const credentials = {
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
  } as unknown as CredentialService;
  let now = options.now ?? 1_000_000;
  const request = options.fetch ?? vi.fn();
  const flow = new OAuthFlow({
    registry: new AppRegistry([
      definition("alpha", "https://alpha.test", { access_type: "offline" }),
      // A definition that tries to rewrite what the flow owns. Local config
      // rather than user input, but it must lose all the same.
      definition("beta", "https://beta.test", {
        client_id: "spoofed",
        redirect_uri: "https://attacker.test/callback",
      }),
      // No client record: never configured in the console.
      definition("gamma", "https://gamma.test"),
      definition(
        "delta",
        "https://delta.test",
        {},
        { pkce: true, basic: true },
      ),
    ]),
    credentials,
    fetch: request,
    now: () => now,
    stateStore: new MemoryOAuthStateStore(),
    stateTtlMs: 100,
  });
  return {
    flow,
    credentials,
    request,
    setStored(value: CredentialSet | null) {
      if (value) rows.set("alpha", value);
      else rows.delete("alpha");
    },
    advance(milliseconds: number) {
      now += milliseconds;
    },
  };
}

function callbackInput(url: URL, code = "sensitive-code") {
  return { state: url.searchParams.get("state")!, code };
}

describe("provider-agnostic OAuth flow", () => {
  it("builds isolated authorization URLs from each selected definition", () => {
    const { flow } = harness();
    const alpha = flow.start("alpha");
    const beta = flow.start("beta");

    expect(alpha.origin).toBe("https://alpha.test");
    expect(alpha.searchParams.get("client_id")).toBe("alpha-client");
    expect(alpha.searchParams.get("scope")).toBe("alpha:read alpha:write");
    expect(alpha.searchParams.get("redirect_uri")).toContain("/alpha/callback");
    expect(alpha.searchParams.get("response_type")).toBe("code");
    expect(beta.origin).toBe("https://beta.test");
    expect(beta.searchParams.get("client_id")).toBe("beta-client");
    expect(beta.searchParams.get("state")).not.toBe(
      alpha.searchParams.get("state"),
    );
  });

  it("carries definition authorization params without letting them displace the flow's own", () => {
    const { flow } = harness();

    // Google issues no refresh token without this, so the connection would
    // expire an hour after every Connect and nothing would say why.
    expect(flow.start("alpha").searchParams.get("access_type")).toBe("offline");

    const beta = flow.start("beta");
    expect(beta.searchParams.get("client_id")).toBe("beta-client");
    expect(beta.searchParams.get("redirect_uri")).toBe(
      "https://warden.test/api/oauth/beta/callback",
    );
  });

  it("refuses to start or exchange for an app whose client credentials are unsaved", async () => {
    const { flow, credentials } = harness();

    expect(() => flow.start("gamma")).toThrow(OAuthFlowError);
    try {
      flow.start("gamma");
    } catch (error) {
      expect(error).toMatchObject({ code: "configuration_error", status: 503 });
    }
    // No state was issued for a flow that could never complete, so a callback
    // arriving with any state at all is still refused.
    await expect(
      flow.callback({ state: "y".repeat(43), code: "code" }),
    ).rejects.toMatchObject({ code: "invalid_state" });
    expect(credentials.store).not.toHaveBeenCalled();
  });

  it("reads client credentials from the vault, never from the environment", () => {
    process.env.ALPHA_ID = "environment-should-not-win";
    try {
      const { flow } = harness();
      expect(flow.start("alpha").searchParams.get("client_id")).toBe(
        "alpha-client",
      );
    } finally {
      delete process.env.ALPHA_ID;
    }
  });

  it("accepts state once and consumes it before successful or failed exchange", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "access",
          refresh_token: "refresh",
          expires_in: 60,
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const { flow, credentials } = harness({ fetch: request });
    const input = callbackInput(flow.start("alpha"));

    await flow.callback(input);
    expect(credentials.store).toHaveBeenCalledWith(
      "alpha",
      expect.objectContaining({
        accessToken: "access",
        refreshToken: "refresh",
      }),
    );
    await expect(flow.callback(input)).rejects.toMatchObject({
      code: "invalid_state",
    });

    const failedInput = callbackInput(flow.start("alpha"));
    request.mockResolvedValueOnce(
      new Response("secret upstream body", { status: 401 }),
    );
    await expect(flow.callback(failedInput)).rejects.toMatchObject({
      code: "exchange_failed",
    });
    await expect(flow.callback(failedInput)).rejects.toMatchObject({
      code: "invalid_state",
    });
  });

  it("proves the code with PKCE and authenticates the client as Basic where the definition says", async () => {
    const tokens = () =>
      new Response(JSON.stringify({ access_token: "access" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const request = vi.fn().mockImplementation(async () => tokens());
    const { flow } = harness({ fetch: request });

    const start = flow.start("delta");
    const challenge = start.searchParams.get("code_challenge");
    expect(start.searchParams.get("code_challenge_method")).toBe("S256");
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/u);

    const { target } = await flow.exchange(callbackInput(start));
    expect(target).not.toHaveProperty("pkceVerifier");
    const [, init] = request.mock.calls[0]!;
    const body = new URLSearchParams(String(init.body));
    const verifier = body.get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
      challenge,
    );
    expect(body.get("client_id")).toBe("delta client");
    expect(body.has("client_secret")).toBe(false);
    expect(init.headers.authorization).toBe(
      `Basic ${Buffer.from("delta+client:s3cret%3A%25").toString("base64")}`,
    );
  });

  it("keeps the body form, and no PKCE, for a definition that asks for neither", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ access_token: "access" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const { flow } = harness({ fetch: request });
    const start = flow.start("alpha");
    expect(start.searchParams.has("code_challenge")).toBe(false);

    await flow.exchange(callbackInput(start));
    const [, init] = request.mock.calls[0]!;
    const body = new URLSearchParams(String(init.body));
    expect(body.has("code_verifier")).toBe(false);
    expect(body.get("client_secret")).toBe("alpha-secret");
    expect(init.headers).not.toHaveProperty("authorization");
  });

  it("rejects missing, malformed, unknown, expired, and denied callbacks safely", async () => {
    const { flow, advance } = harness();
    await expect(flow.callback({ code: "code" })).rejects.toMatchObject({
      code: "invalid_state",
    });
    await expect(
      flow.callback({ state: "bad", code: "code" }),
    ).rejects.toMatchObject({ code: "invalid_state" });
    await expect(
      flow.callback({ state: "x".repeat(43), code: "code" }),
    ).rejects.toMatchObject({ code: "invalid_state" });
    const expired = callbackInput(flow.start("alpha"));
    advance(101);
    await expect(flow.callback(expired)).rejects.toMatchObject({
      code: "invalid_state",
    });
    const denied = flow.start("alpha").searchParams.get("state")!;
    await expect(
      flow.callback({ state: denied, error: "access_denied" }),
    ).rejects.toMatchObject({ code: "authorization_denied" });
  });

  it("never includes callback or upstream secrets in controlled errors", async () => {
    const secret = "do-not-leak-token-or-code";
    const request = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: secret }), { status: 400 }),
      );
    const { flow, credentials } = harness({ fetch: request });
    let caught: unknown;
    try {
      await flow.callback(callbackInput(flow.start("alpha"), secret));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OAuthFlowError);
    expect(JSON.stringify(caught)).not.toContain(secret);
    expect(credentials.store).not.toHaveBeenCalled();
  });

  it("refreshes expired credentials, preserves refresh token, and persists before returning", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "fresh",
          expires_in: 30,
          token_type: "Bearer",
        }),
        { status: 200 },
      ),
    );
    const { flow, setStored, credentials } = harness({ fetch: request });
    setStored({
      type: "oauth2",
      accessToken: "stale",
      refreshToken: "keep-refresh",
      expiresAt: 999_999,
    });

    await expect(flow.credentialsForUse("alpha")).resolves.toMatchObject({
      accessToken: "fresh",
      refreshToken: "keep-refresh",
      expiresAt: 1_030_000,
    });
    expect(credentials.replace).toHaveBeenCalledWith(
      "alpha",
      expect.objectContaining({ accessToken: "fresh" }),
    );
    const body = String(
      (request as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body,
    );
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toContain("refresh_token=keep-refresh");
  });

  it("requires reconnect without a refresh token and never persists malformed refreshes", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ expires_in: 30 }), { status: 200 }),
      );
    const { flow, setStored, credentials } = harness({ fetch: request });
    setStored({ type: "oauth2", accessToken: "stale", expiresAt: 1 });
    await expect(flow.credentialsForUse("alpha")).rejects.toMatchObject({
      code: "reconnect_required",
    });
    setStored({
      type: "oauth2",
      accessToken: "stale",
      refreshToken: "refresh",
      expiresAt: 1,
    });
    await expect(flow.credentialsForUse("alpha")).rejects.toMatchObject({
      code: "exchange_failed",
    });
    expect(credentials.replace).not.toHaveBeenCalled();
  });
});
