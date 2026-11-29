import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { AppRegistry, appDefinitionSchema } from ".";
import { DefinitionIntegration } from "../integrations/definition";
import type { CredentialService } from "../credentials/service";
import { MemoryOAuthStateStore, OAuthFlow } from "../oauth/service";

async function slackDefinition() {
  return appDefinitionSchema.parse(
    JSON.parse(await readFile("apps/slack.json", "utf8")),
  );
}

describe("Slack acceptance scenarios", () => {
  it("uses the shared OAuth flow and stores the connected Slack credential", async () => {
    const definition = await slackDefinition();
    const credentials = {
      store: vi.fn(),
      replace: vi.fn(),
      load: vi.fn((appId: string) =>
        appId === "slack:oauth-client"
          ? {
              type: "oauth2" as const,
              clientId: "slack-client-id",
              clientSecret: "slack-client-secret",
            }
          : null,
      ),
    } as unknown as CredentialService;
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ access_token: "xoxb-connected" }), {
        status: 200,
      }),
    );
    const flow = new OAuthFlow({
      registry: new AppRegistry([definition]),
      credentials,
      fetch: request,
      stateStore: new MemoryOAuthStateStore(),
    });

    const authorization = flow.start("slack");
    expect(authorization.origin + authorization.pathname).toBe(
      "https://slack.com/oauth/v2/authorize",
    );
    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      client_id: "slack-client-id",
      scope: "channels:read channels:history chat:write",
    });

    await flow.callback({
      state: authorization.searchParams.get("state")!,
      code: "slack-code",
    });
    expect(credentials.store).toHaveBeenCalledWith("slack", {
      type: "oauth2",
      accessToken: "xoxb-connected",
      refreshToken: undefined,
      expiresAt: undefined,
    });
  });

  it("publishes and dispatches every declared Slack tool using its mapping and stored token", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
    const integration = new DefinitionIntegration(await slackDefinition(), {
      fetch: request,
    });
    const credentials = { type: "oauth2" as const, accessToken: "xoxb-stored" };

    expect(
      integration
        .getTools()
        .map(({ name, inputSchema }) => ({ name, inputSchema })),
    ).toEqual([
      expect.objectContaining({ name: "slack_list_channels" }),
      expect.objectContaining({
        name: "slack_channel_history",
        inputSchema: expect.objectContaining({ required: ["channel"] }),
      }),
      expect.objectContaining({
        name: "slack_post_message",
        inputSchema: expect.objectContaining({ required: ["channel", "text"] }),
      }),
    ]);

    await integration.execute(
      "slack_list_channels",
      { limit: 25 },
      credentials,
    );
    await integration.execute(
      "slack_channel_history",
      { channel: "C123", limit: 10 },
      credentials,
    );
    await integration.execute(
      "slack_post_message",
      { channel: "C123", text: "Hello" },
      credentials,
    );

    expect(
      request.mock.calls.map(([url, init]) => ({
        url: url.toString(),
        method: init.method,
        authorization: init.headers.Authorization,
        body: init.body,
      })),
    ).toEqual([
      {
        url: "https://slack.com/api/conversations.list?limit=25",
        method: "GET",
        authorization: "Bearer xoxb-stored",
        body: undefined,
      },
      {
        url: "https://slack.com/api/conversations.history?channel=C123&limit=10",
        method: "GET",
        authorization: "Bearer xoxb-stored",
        body: undefined,
      },
      {
        url: "https://slack.com/api/chat.postMessage",
        method: "POST",
        authorization: "Bearer xoxb-stored",
        body: JSON.stringify({ channel: "C123", text: "Hello" }),
      },
    ]);
  });
});
