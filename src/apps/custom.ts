import { existsSync } from "node:fs";
import { guardedFetch } from "../lib/egress";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { appDefinitionDirectories, customAppsDirectory } from "./directories";
import { importMcpTools, type McpTool } from "./mcp-import";
import { loadAppRegistry, validationMessage } from "./registry";
import {
  appDefinitionSchema,
  isAllowedRequestUrl,
  type AppDefinition,
} from "./schema";

const ID_PATTERN = /^[a-z][a-z0-9_-]*$/u;
const MCP_TIMEOUT_MS = 15_000;

export class CustomAppError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "CustomAppError";
  }
}

export function customAppErrorResponse(error: unknown): Response {
  if (error instanceof CustomAppError)
    return Response.json({ error: error.message }, { status: error.status });
  return Response.json(
    { error: "The app could not be saved." },
    { status: 500 },
  );
}

function customFile(id: string): string {
  if (!ID_PATTERN.test(id)) throw new CustomAppError("App was not found.", 404);
  return join(customAppsDirectory(), `${id}.json`);
}

export function isCustomApp(id: string): boolean {
  return ID_PATTERN.test(id) && existsSync(customFile(id));
}

export async function saveCustomApp(input: unknown): Promise<AppDefinition> {
  const parsed = appDefinitionSchema.safeParse(input);
  if (!parsed.success)
    throw new CustomAppError(validationMessage(parsed.error), 400);
  const definition = parsed.data;

  const { registry } = await loadAppRegistry(appDefinitionDirectories());
  if (registry.getApp(definition.id) && !isCustomApp(definition.id))
    throw new CustomAppError(
      `“${definition.id}” is a built-in app. Give yours a different id.`,
      409,
    );
  for (const tool of definition.tools) {
    const owner = registry.getTool(tool.name)?.appId;
    if (owner && owner !== definition.id)
      throw new CustomAppError(
        `The tool name ${tool.name} is already used by ${owner}.`,
        409,
      );
  }

  await mkdir(customAppsDirectory(), { recursive: true });
  await writeFile(
    customFile(definition.id),
    `${JSON.stringify(input, null, 2)}\n`,
  );
  return definition;
}

export async function deleteCustomApp(id: string): Promise<void> {
  if (!isCustomApp(id)) throw new CustomAppError("App was not found.", 404);
  await rm(customFile(id));
}

export function idFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^[^a-z]+|_+$/gu, "")
    .slice(0, 24);
}

async function listMcpTools(
  url: string,
  token: string | null,
): Promise<McpTool[]> {
  const client = new Client({ name: "warden", version: "1.0.0" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: {
          headers: token ? { authorization: `Bearer ${token}` } : {},
          signal: AbortSignal.timeout(MCP_TIMEOUT_MS),
        },
        fetch: guardedFetch(),
      }),
    );
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : {});
      tools.push(...(page.tools as McpTool[]));
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  } finally {
    await client.close().catch(() => {});
  }
}

export interface McpImport {
  name: string;
  url: string;
  token: string | null;
}

export async function importMcpServer(
  input: McpImport,
): Promise<{ definition: AppDefinition; skipped: string[] }> {
  const name = input.name.trim();
  const id = idFromName(name);
  if (!id)
    throw new CustomAppError(
      "Give the app a name that starts with a letter.",
      400,
    );
  if (!isAllowedRequestUrl(input.url))
    throw new CustomAppError(
      "The server address must use https, or http on a private network.",
      400,
    );

  let listed: McpTool[];
  try {
    listed = await listMcpTools(input.url, input.token);
  } catch {
    throw new CustomAppError(
      "Warden could not list that server’s tools. Check the address and token.",
      502,
    );
  }

  const prefix = `${id.replace(/-/gu, "_")}_`;
  const { tools, skipped } = importMcpTools(listed, input.url, prefix);
  if (!tools.length)
    throw new CustomAppError(
      skipped.length
        ? `None of the server’s tools could be used: ${skipped.join("; ")}`
        : "That server offers no tools.",
      400,
    );

  const definition = await saveCustomApp({
    id,
    metadata: {
      name,
      description: `Tools from the MCP server at ${new URL(input.url).host}.`,
      icon: "plug",
      version: "1.0.0",
    },
    toolPrefix: prefix,
    authentication: { type: input.token ? "bearer" : "none" },
    tools,
  });
  return { definition, skipped };
}
