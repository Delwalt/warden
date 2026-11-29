import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { appDefinitionSchema } from "../apps/schema";
import { DefinitionIntegration } from "./definition";
import { callMcpTool, resultOf } from "./mcp-call";

const TOKEN = "secret-token";

/** A stateless MCP server answering in-process. */
function mcpServer(answer: (name: string, args: unknown) => CallToolResult) {
  const calls: { name: string; args: unknown; auth: string | null }[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const auth = request.headers.get("authorization");
    if (auth !== `Bearer ${TOKEN}`)
      return Response.json({ error: "unauthorized" }, { status: 401 });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const server = new Server(
      { name: "test", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      calls.push({ name: params.name, args: params.arguments, auth });
      return answer(params.name, params.arguments);
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

const app = appDefinitionSchema.parse({
  id: "docs",
  metadata: { name: "Docs", description: "Test", icon: "file", version: "1" },
  authentication: { type: "bearer" },
  toolPrefix: "docs_",
  tools: [
    {
      name: "docs_search",
      description: "Search",
      parameters: {
        query: {
          type: "string",
          description: "What",
          required: true,
          sensitive: true,
        },
      },
      execution: {
        mcp: {
          url: "http://docs:3000/api/mcp",
          tool: "docs_search",
          readOnly: true,
        },
      },
    },
    {
      name: "docs_trash",
      description: "Trash",
      parameters: { id: { type: "string", description: "Id", required: true } },
      execution: {
        mcp: { url: "http://docs:3000/api/mcp", tool: "docs_trash" },
      },
    },
  ],
});

const credential = { type: "token" as const, token: TOKEN };

describe("MCP-backed tools", () => {
  it("call the upstream tool with the bearer and return its JSON", async () => {
    const server = mcpServer(() => ({
      content: [
        { type: "text", text: JSON.stringify({ hits: [{ id: "a" }] }) },
      ],
    }));
    const integration = new DefinitionIntegration(app, { fetch: server.fetch });
    const result = await integration.execute(
      "docs_search",
      { query: "pan" },
      credential,
    );
    expect(result).toEqual({ ok: true, data: { hits: [{ id: "a" }] } });
    expect(server.calls).toEqual([
      { name: "docs_search", args: { query: "pan" }, auth: `Bearer ${TOKEN}` },
    ]);
  });

  it("validate parameters before anything is sent", async () => {
    const server = mcpServer(() => ({ content: [] }));
    const integration = new DefinitionIntegration(app, { fetch: server.fetch });
    const result = await integration.execute(
      "docs_search",
      { other: 1 },
      credential,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_parameters" },
    });
    expect(server.calls).toEqual([]);
  });

  it("report a refused token as an authentication error", async () => {
    const server = mcpServer(() => ({ content: [] }));
    const integration = new DefinitionIntegration(app, { fetch: server.fetch });
    const result = await integration.execute(
      "docs_search",
      { query: "x" },
      { type: "token", token: "wrong" },
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "authentication_error" },
    });
  });

  it("pass the app's own refusal on as a bounded execution error", async () => {
    const server = mcpServer(() => ({
      isError: true,
      content: [{ type: "text", text: "No document with that id" }],
    }));
    const integration = new DefinitionIntegration(app, { fetch: server.fetch });
    const result = await integration.execute(
      "docs_trash",
      { id: "x" },
      credential,
    );
    expect(result).toEqual({
      ok: false,
      error: {
        code: "tool_execution_error",
        message: "The app refused: No document with that id",
      },
    });
  });

  it("time out an app that never answers", async () => {
    const hang = (() =>
      new Promise<Response>(() => {})) as typeof globalThis.fetch;
    const result = await callMcpTool({
      url: "http://docs:3000/api/mcp",
      tool: "docs_search",
      arguments: {},
      token: TOKEN,
      timeoutMs: 50,
      fetch: hang,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "tool_execution_error" },
    });
  });

  it("are read-only by their definition, and never unattended unless declared", () => {
    const tools = new DefinitionIntegration(app).getTools();
    const search = tools.find((tool) => tool.name === "docs_search")!;
    const trash = tools.find((tool) => tool.name === "docs_trash")!;
    expect(search.annotations).toEqual({ readOnlyHint: true });
    expect(search._meta?.["warden/unattendedSafe"]).toBeUndefined();
    expect(search.sensitiveParameters).toEqual(["query"]);
    expect(trash.annotations).toBeUndefined();
  });

  it("refuse an MCP tool on an OAuth app", () => {
    const oauth = {
      ...app,
      authentication: {
        type: "oauth2",
        authorizationUrl: "https://a.example/auth",
        tokenUrl: "https://a.example/token",
        redirectUri: "https://w.example/cb",
      },
    };
    expect(appDefinitionSchema.safeParse(oauth).success).toBe(false);
  });
});

describe("resultOf", () => {
  it("puts images in `images` with the caption just before each", () => {
    const result = resultOf([
      { type: "text", text: JSON.stringify({ id: "d1", pages: 2 }) },
      { type: "text", text: "Page 1 of 2" },
      { type: "image", mimeType: "image/jpeg", data: "AAA" },
      { type: "text", text: "Page 2 of 2" },
      { type: "image", mimeType: "image/jpeg", data: "BBB" },
    ]);
    expect(result).toEqual({
      ok: true,
      data: {
        id: "d1",
        pages: 2,
        images: [
          { mimeType: "image/jpeg", data: "AAA", caption: "Page 1 of 2" },
          { mimeType: "image/jpeg", data: "BBB", caption: "Page 2 of 2" },
        ],
      },
    });
  });

  it("keeps plain text and counts content it cannot carry", () => {
    expect(resultOf([{ type: "text", text: "done" }])).toEqual({
      ok: true,
      data: "done",
    });
    expect(
      resultOf([
        { type: "text", text: "done" },
        { type: "audio", data: "x", mimeType: "audio/wav" },
      ]),
    ).toEqual({ ok: true, data: { result: "done", droppedContent: 1 } });
  });
});
