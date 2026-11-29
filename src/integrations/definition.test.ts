import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { appDefinitionSchema } from "../apps/schema";
import { DefinitionIntegration } from "./definition";

async function slackApp() {
  const definition = appDefinitionSchema.parse(
    JSON.parse(await readFile("apps/slack.json", "utf8")),
  );
  if (definition.authentication.type !== "oauth2")
    throw new Error("expected OAuth");
  return definition;
}

describe("DefinitionIntegration", () => {
  it("publishes every Slack schema and executes its declarative mappings with stored OAuth access credentials", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, channel: "C123", ts: "1.0" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const integration = new DefinitionIntegration(await slackApp(), {
      fetch: request,
    });

    expect(
      integration
        .getTools()
        .map(({ name, inputSchema }) => ({ name, inputSchema })),
    ).toEqual([
      expect.objectContaining({
        name: "slack_list_channels",
        inputSchema: expect.objectContaining({
          properties: { limit: expect.any(Object) },
        }),
      }),
      expect.objectContaining({
        name: "slack_channel_history",
        inputSchema: expect.objectContaining({ required: ["channel"] }),
      }),
      expect.objectContaining({
        name: "slack_post_message",
        inputSchema: expect.objectContaining({ required: ["channel", "text"] }),
      }),
    ]);

    await expect(
      integration.execute(
        "slack_post_message",
        { channel: "C123", text: "Hello, Slack" },
        { type: "oauth2", accessToken: "xoxb-stored-token" },
      ),
    ).resolves.toEqual({
      ok: true,
      data: { ok: true, channel: "C123", ts: "1.0" },
    });
    expect(request).toHaveBeenCalledWith(
      new URL("https://slack.com/api/chat.postMessage"),
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer xoxb-stored-token",
        }),
        body: JSON.stringify({ channel: "C123", text: "Hello, Slack" }),
      }),
    );
  });

  it("rejects invalid input and returns Slack application errors through the generic dispatcher contract", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: false, error: "channel_not_found" }), {
        status: 200,
      }),
    );
    const integration = new DefinitionIntegration(await slackApp(), {
      fetch: request,
    });
    await expect(
      integration.execute(
        "slack_channel_history",
        {},
        { type: "oauth2", accessToken: "xoxb" },
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_parameters" },
    });
    await expect(
      integration.execute(
        "slack_channel_history",
        { channel: "C123" },
        { type: "oauth2", accessToken: "xoxb" },
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "tool_execution_error" },
    });
  });
});

// A camelCase parameter is not exotic: the app schema allows it on purpose,
// because that is what real APIs are shaped like. These two cases exist
// because the templater once accepted only lowercase, which made
// `{{parameters.maxResults}}` substitute into nothing and travel to Google
// verbatim — a 400 that Warden could only report as "the provider refused".
describe("camelCase parameter references", () => {
  const app = appDefinitionSchema.parse({
    id: "camel",
    metadata: {
      name: "Camel",
      description: "Templating fixture",
      icon: "circle",
      version: "1",
    },
    authentication: { type: "bearer" },
    tools: [
      {
        name: "camel_search",
        description: "Search with camelCase parameters",
        parameters: {
          query: { type: "string", description: "Query", required: false },
          maxResults: {
            type: "integer",
            description: "Cap",
            required: false,
          },
          messageId: { type: "string", description: "Id", required: false },
        },
        execution: {
          method: "GET",
          url: "https://provider.test/v1/messages/{{parameters.messageId}}",
          query: {
            q: "{{parameters.query}}",
            maxResults: "{{parameters.maxResults}}",
          },
        },
      },
    ],
  });

  it("substitutes camelCase names into the query string and the path", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(Response.json({ messages: [] }, { status: 200 }));
    const result = await new DefinitionIntegration(app, {
      fetch: request as unknown as typeof fetch,
    }).execute(
      "camel_search",
      { query: "statement", maxResults: 10, messageId: "abc123" },
      { type: "token", token: "t" },
    );

    expect(result.ok).toBe(true);
    const url = new URL(String(request.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/v1/messages/abc123");
    expect(url.searchParams.get("maxResults")).toBe("10");
    expect(url.searchParams.get("q")).toBe("statement");
  });

  it("drops an absent optional parameter instead of sending its placeholder", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(Response.json({ messages: [] }, { status: 200 }));
    const result = await new DefinitionIntegration(app, {
      fetch: request as unknown as typeof fetch,
    }).execute(
      "camel_search",
      { query: "statement", messageId: "abc123" },
      { type: "token", token: "t" },
    );

    expect(result.ok).toBe(true);
    const url = new URL(String(request.mock.calls[0]?.[0]));
    expect(url.searchParams.has("maxResults")).toBe(false);
    expect(url.toString()).not.toContain("%7B%7B");
  });
});

// A provider that never answers must not hang the caller. The approve route
// claims an approval before it executes, so a hung request there leaves a row
// approved with no result and nothing to answer again — see the deadline in
// definition.ts.
describe("a provider that does not answer", () => {
  it("gives up on its own deadline and reports it as an execution failure", async () => {
    const definition = appDefinitionSchema.parse(
      JSON.parse(await readFile("tests/fixtures/test-apps/relay.json", "utf8")),
    );
    const request = vi
      .fn()
      .mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    const integration = new DefinitionIntegration(definition, {
      fetch: request as unknown as typeof globalThis.fetch,
    });

    const result = await integration.execute("relay_health", {}, null);

    expect(request.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      ok: false,
      error: {
        code: "tool_execution_error",
        message: "The provider did not answer within 30s.",
      },
    });
  });
});

describe("a provider that refuses", () => {
  async function relay() {
    return appDefinitionSchema.parse(
      JSON.parse(await readFile("tests/fixtures/test-apps/relay.json", "utf8")),
    );
  }

  async function refuseWith(
    body: unknown,
    status = 400,
  ): Promise<string | undefined> {
    const integration = new DefinitionIntegration(await relay(), {
      fetch: vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify(body), { status }),
        ) as unknown as typeof globalThis.fetch,
    });
    const result = await integration.execute("relay_health", {}, null);
    return result.ok ? undefined : result.error.message;
  }

  it("carries the sentence the app server wrote, wherever it wrote it", async () => {
    // A 400 is exactly the case where the status alone sends you reading the
    // definition while the provider has already said what is wrong.
    expect(await refuseWith({ message: "branch agent/x does not exist" })).toBe(
      "Provider returned an error (HTTP 400): branch agent/x does not exist",
    );
    expect(
      await refuseWith({ ok: false, error: "channel_not_found" }, 200),
    ).toBe("Provider returned an error (HTTP 200): channel_not_found");
    expect(
      await refuseWith({ error: { message: "Insufficient Permission" } }, 403),
    ).toBe("Provider returned an error (HTTP 403): Insufficient Permission");
    expect(await refuseWith({ detail: "ticket not found" }, 404)).toBe(
      "Provider returned an error (HTTP 404): ticket not found",
    );
  });

  it("still says something when the body carries no message", async () => {
    expect(await refuseWith({ unhelpful: true }, 502)).toBe(
      "Provider returned an error (HTTP 502)",
    );
  });

  it("caps the message, so an error body cannot become the transcript", async () => {
    const message = await refuseWith({ message: "x".repeat(1000) }, 400);
    expect(message).toHaveLength(
      "Provider returned an error (HTTP 400): ".length + 301,
    );
    expect(message?.endsWith("…")).toBe(true);
  });
});

describe("path parameter traversal", () => {
  async function giteaApp() {
    return appDefinitionSchema.parse(
      JSON.parse(await readFile("apps/gitea.json", "utf8")),
    );
  }

  it("declares GET tools safe for unattended reads without naming any one app", async () => {
    const tools = new DefinitionIntegration(await giteaApp()).getTools();
    expect(tools.find(({ name }) => name === "gitea_read_file")).toMatchObject({
      annotations: { readOnlyHint: true },
      _meta: { "warden/unattendedSafe": true },
    });
    expect(
      tools.find(({ name }) => name === "gitea_create_issue")?.annotations,
    ).toBeUndefined();
  });

  it("refuses a path parameter that climbs out of the declared endpoint", async () => {
    const request = vi.fn();
    const integration = new DefinitionIntegration(await giteaApp(), {
      fetch: request,
    });

    const result = await integration.execute(
      "gitea_list_issues",
      { owner: "../../../../api/v1/admin", repo: "users" },
      { type: "token", token: "t" },
    );

    // Nothing may leave the process: policy is keyed on the tool name, so the
    // request this would have built is one no rule was written for.
    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_parameters" },
    });
  });

  it("still allows a nested file path, which is why `/` survives encoding", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ path: "a/b/c.md" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const integration = new DefinitionIntegration(await giteaApp(), {
      fetch: request,
    });

    const result = await integration.execute(
      "gitea_read_file",
      { owner: "acme", repo: "site", path: "docs/deep/nested.md" },
      { type: "token", token: "t" },
    );

    expect(result).toMatchObject({ ok: true });
    expect(String(request.mock.calls[0]![0])).toBe(
      "https://gitea.com/api/v1/repos/acme/site/contents/docs/deep/nested.md",
    );
  });
});

describe("a branch name is one path segment", () => {
  async function giteaApp() {
    return appDefinitionSchema.parse(
      JSON.parse(await readFile("apps/gitea.json", "utf8")),
    );
  }

  async function urlFor(
    tool: string,
    parameters: Record<string, unknown>,
  ): Promise<string> {
    const request = vi.fn().mockResolvedValue(
      new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const integration = new DefinitionIntegration(await giteaApp(), {
      fetch: request as unknown as typeof globalThis.fetch,
    });
    await integration.execute(tool, parameters, { type: "token", token: "t" });
    return String(request.mock.calls[0]![0]);
  }

  it("keeps the tree entries, which a select without `items` silently threw away", async () => {
    // The shape Gitea 1.25.5 actually answers with: the entries are wrapped in an envelope,
    // not returned as a bare array like every other list endpoint here. Declaring `fields`
    // with no `items` projected the *envelope*, where `sha` was the only declared field that
    // existed — so the tool answered `{ sha }` and nothing else. Courier read that as "Gitea's
    // file-tree API returns empty listings", blamed Gitea, and started a whole workspace task
    // to do what this call is for.
    const request = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          sha: "254b00c",
          url: "https://gitea.com/api/v1/repos/acme/site/git/trees/254b00c",
          tree: [
            {
              path: "apps/server/src/agent/run.ts",
              mode: "100644",
              type: "blob",
              size: 18_000,
              sha: "abc",
              url: "https://gitea.com/blobs/abc",
            },
            {
              path: "apps",
              mode: "040000",
              type: "tree",
              sha: "def",
              url: "http://x/def",
            },
          ],
          truncated: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const integration = new DefinitionIntegration(await giteaApp(), {
      fetch: request as unknown as typeof globalThis.fetch,
    });

    const result = await integration.execute(
      "gitea_list_files",
      { owner: "acme", repo: "site", ref: "main" },
      { type: "token", token: "t" },
    );

    expect(result).toMatchObject({
      ok: true,
      data: {
        tree: [
          { path: "apps/server/src/agent/run.ts", type: "blob", size: 18_000 },
          { path: "apps", type: "tree" },
        ],
      },
    });
    // `truncated` survives too: the description promises it, and it is the difference
    // between "that is the whole repository" and "that is the first page of it".
    expect((result as { data: { truncated: boolean } }).data.truncated).toBe(
      false,
    );
  });

  it("encodes the slashes in a ref, because Gitea routes it as one segment", async () => {
    // Verified against Gitea 1.25.5: `git/trees/agent/modular-prompt` answers
    // "404 page not found" — no route matched — while the encoded form resolves
    // to the branch tip. Unencoded, every agent/ branch is invisible.
    const url = await urlFor("gitea_list_files", {
      owner: "personal",
      repo: "site",
      ref: "agent/modular-prompt",
    });
    expect(url).toContain("/git/trees/agent%2Fmodular-prompt");
  });

  it("does the same for deleting a branch, which had the bug and no tool to show it", async () => {
    const url = await urlFor("gitea_delete_branch", {
      owner: "personal",
      repo: "site",
      branch: "agent/modular-prompt",
    });
    expect(url).toContain("/branches/agent%2Fmodular-prompt");
  });

  it("still lets a file path keep its slashes, which is the opposite case", async () => {
    const url = await urlFor("gitea_read_file", {
      owner: "personal",
      repo: "site",
      path: "apps/server/src/agent/run.ts",
    });
    expect(url).toContain("/contents/apps/server/src/agent/run.ts");
  });

  it("refuses a dot segment even where slashes are encoded", async () => {
    const request = vi.fn();
    const integration = new DefinitionIntegration(await giteaApp(), {
      fetch: request as unknown as typeof globalThis.fetch,
    });
    const result = await integration.execute(
      "gitea_delete_branch",
      { owner: "acme", repo: "site", branch: ".." },
      { type: "token", token: "t" },
    );
    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_parameters" },
    });
  });
});

describe("file parameters", () => {
  const app = appDefinitionSchema.parse({
    id: "papers",
    metadata: {
      name: "Papers",
      description: "Upload fixture",
      icon: "circle",
      version: "1",
    },
    authentication: { type: "bearer" },
    tools: [
      {
        name: "papers_upload",
        description: "Add a document",
        parameters: {
          file: {
            type: "object",
            format: "file",
            description: "The attachment",
            required: true,
          },
          pin: { type: "string", description: "A PIN", sensitive: true },
        },
        execution: {
          method: "POST",
          url: "https://provider.test/upload",
          body: { file: "{{parameters.file}}", pin: "{{parameters.pin}}" },
        },
      },
    ],
  });
  const file = {
    name: "a.pdf",
    mimeType: "application/pdf",
    data: Buffer.from("%PDF").toString("base64"),
  };

  it("advertises a file as a media id and names the sensitive parameters", () => {
    const [tool] = new DefinitionIntegration(app).getTools();
    expect(
      (tool.inputSchema as { properties: Record<string, unknown> }).properties
        .file,
    ).toEqual({
      type: "string",
      format: "media_id",
      description: "The attachment",
    });
    expect(tool.sensitiveParameters).toEqual(["pin"]);
  });

  it("sends the attachment as it arrived and refuses anything but one", async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    const integration = new DefinitionIntegration(app, {
      fetch: request as unknown as typeof fetch,
    });
    const credentials = { type: "token" as const, token: "t" };

    expect(
      (await integration.execute("papers_upload", { file }, credentials)).ok,
    ).toBe(true);
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body)).file).toEqual(
      file,
    );

    for (const wrong of [
      "media-123",
      { name: "a.pdf" },
      { ...file, data: "not base64!" },
    ])
      expect(
        (
          await integration.execute(
            "papers_upload",
            { file: wrong },
            credentials,
          )
        ).ok,
      ).toBe(false);
  });

  it("allows a file only on an object parameter", () => {
    const tool = app.tools[0];
    expect(() =>
      appDefinitionSchema.parse({
        ...app,
        tools: [
          {
            ...tool,
            parameters: {
              file: { type: "string", format: "file", description: "x" },
            },
          },
        ],
      }),
    ).toThrow(/file is only allowed when type is object/);
  });
});
