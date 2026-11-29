import { describe, expect, it, vi } from "vitest";
import { loadAppRegistry } from "./index";
import { DefinitionIntegration } from "../integrations/definition";
import type { RegisteredApp } from "./registry";

async function xApp(): Promise<RegisteredApp> {
  const { registry, errors } = await loadAppRegistry("./apps");
  expect(errors).toEqual([]);
  const app = registry.getApp("x");
  if (!app) throw new Error("x definition did not load");
  return app;
}

const CREDENTIALS = {
  type: "oauth2" as const,
  accessToken: "x-access",
  refreshToken: "x-refresh",
};

async function call(tool: string, parameters: Record<string, unknown>) {
  const fetchSpy = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
  const result = await new DefinitionIntegration(await xApp(), {
    fetch: fetchSpy as unknown as typeof globalThis.fetch,
  }).execute(tool, parameters, CREDENTIALS);
  const [url, init] = fetchSpy.mock.calls[0] ?? [];
  return {
    result,
    fetchSpy,
    url: url === undefined ? undefined : new URL(String(url)),
    method: init?.method as string | undefined,
    headers: init?.headers as Record<string, string> | undefined,
    body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
  };
}

describe("the X connector", () => {
  it("signs in with PKCE and authenticates the client as Basic, as X requires", async () => {
    const auth = (await xApp()).authentication;
    expect(auth).toMatchObject({
      type: "oauth2",
      pkce: true,
      tokenEndpointAuth: "client_secret_basic",
      scopes: ["tweet.read", "users.read", "tweet.write", "offline.access"],
    });
  });

  it("holds every publishing tool for approval, whatever the agent's rules", async () => {
    const tools = new DefinitionIntegration(await xApp()).getTools();
    const held = tools
      .filter((tool) => tool.approval === "required")
      .map((tool) => tool.name)
      .sort();
    expect(held).toEqual(["x_create_post", "x_delete_post", "x_reply"]);
    for (const tool of tools.filter((each) => each.approval !== "required"))
      expect(tool.annotations?.readOnlyHint).toBe(true);
  });

  it("says what it costs, so the agent page can say it too", async () => {
    expect((await xApp()).metadata.cost).toMatch(/\$0\.005 per post read/u);
  });

  it("sends the bearer token and asks for a small page by default", async () => {
    const sent = await call("x_search_recent", { query: "from:nasa" });
    expect(sent.headers?.Authorization).toBe("Bearer x-access");
    expect(sent.url?.pathname).toBe("/2/tweets/search/recent");
    expect(sent.url?.searchParams.get("query")).toBe("from:nasa");
    expect(sent.url?.searchParams.has("max_results")).toBe(false);
  });

  it.each([
    ["x_me", {}, "GET", "/2/users/me"],
    ["x_get_user", { username: "nasa" }, "GET", "/2/users/by/username/nasa"],
    ["x_get_post", { id: "1799" }, "GET", "/2/tweets/1799"],
    [
      "x_user_posts",
      { user_id: "11348282", max_results: 5 },
      "GET",
      "/2/users/11348282/tweets",
    ],
    ["x_mentions", { user_id: "42" }, "GET", "/2/users/42/mentions"],
    ["x_delete_post", { id: "1799" }, "DELETE", "/2/tweets/1799"],
  ])(
    "%s goes to the right endpoint",
    async (tool, parameters, method, path) => {
      const sent = await call(tool, parameters);
      expect(sent.method).toBe(method);
      expect(sent.url?.origin).toBe("https://api.x.com");
      expect(sent.url?.pathname).toBe(path);
    },
  );

  it("posts and replies with the body X expects", async () => {
    const post = await call("x_create_post", { text: "Hello" });
    expect(post.method).toBe("POST");
    expect(post.url?.pathname).toBe("/2/tweets");
    expect(post.body).toEqual({ text: "Hello" });

    const reply = await call("x_reply", { in_reply_to: "1799", text: "Yes" });
    expect(reply.body).toEqual({
      text: "Yes",
      reply: { in_reply_to_tweet_id: "1799" },
    });
  });

  it("refuses a post id that would leave the endpoint", async () => {
    const sent = await call("x_get_post", { id: ".." });
    expect(sent.result.ok).toBe(false);
    expect(sent.fetchSpy).not.toHaveBeenCalled();
  });

  it("knows the account by its numeric id", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { id: "2244994945", username: "XDevelopers" },
        }),
        { status: 200 },
      ),
    );
    const identity = await new DefinitionIntegration(await xApp(), {
      fetch: fetchSpy as unknown as typeof globalThis.fetch,
    }).identify(CREDENTIALS);
    expect(identity).toEqual({
      ok: true,
      data: { show: "XDevelopers", key: "2244994945" },
    });
  });
});
