import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { IntegrationResult } from "./types";

const MESSAGE_LIMIT = 500;
const CAPTION_LIMIT = 200;

type Block = { type: string; text?: string; mimeType?: string; data?: string };
type Image = { mimeType: string; data: string; caption?: string };

export interface McpCall {
  url: string;
  tool: string;
  arguments: Record<string, unknown>;
  token: string | null;
  timeoutMs: number;
  fetch?: typeof globalThis.fetch;
}

const failure = (
  code: "authentication_error" | "tool_execution_error",
  message: string,
): IntegrationResult<never> => ({ ok: false, error: { code, message } });

const bounded = (text: string) => {
  const flat = text.trim().replace(/\s+/gu, " ");
  return flat.length > MESSAGE_LIMIT
    ? `${flat.slice(0, MESSAGE_LIMIT)}…`
    : flat;
};

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// `images` is the shape agent runtimes lift out of any tool result; a short
// text block just before an image is its caption.
export function resultOf(blocks: Block[]): IntegrationResult {
  const texts: string[] = [];
  const images: Image[] = [];
  let dropped = 0;
  blocks.forEach((block, index) => {
    if (block.type === "image" && block.mimeType && block.data) {
      const before = blocks[index - 1];
      const caption =
        index > 1 &&
        before?.type === "text" &&
        before.text &&
        before.text.length <= CAPTION_LIMIT
          ? texts.pop()
          : undefined;
      images.push({
        mimeType: block.mimeType,
        data: block.data,
        ...(caption ? { caption } : {}),
      });
    } else if (block.type === "text" && typeof block.text === "string") {
      texts.push(block.text);
    } else {
      dropped += 1;
    }
  });
  const body: unknown =
    texts.length === 0
      ? null
      : texts.length === 1
        ? parsed(texts[0]!)
        : texts.join("\n");
  if (!images.length && !dropped) return { ok: true, data: body };
  return {
    ok: true,
    data: {
      ...(isRecord(body) ? body : { result: body }),
      ...(images.length ? { images } : {}),
      ...(dropped ? { droppedContent: dropped } : {}),
    },
  };
}

export async function callMcpTool(call: McpCall): Promise<IntegrationResult> {
  const signal = AbortSignal.timeout(call.timeoutMs);
  const transport = new StreamableHTTPClientTransport(new URL(call.url), {
    requestInit: {
      signal,
      ...(call.token
        ? { headers: { authorization: `Bearer ${call.token}` } }
        : {}),
    },
    ...(call.fetch ? { fetch: call.fetch } : {}),
  });
  const client = new Client({ name: "warden", version: "1.0.0" });
  try {
    await client.connect(transport, { signal, timeout: call.timeoutMs });
    const result = await client.callTool(
      { name: call.tool, arguments: call.arguments },
      undefined,
      { signal, timeout: call.timeoutMs },
    );
    const blocks = (result.content ?? []) as Block[];
    if (result.isError) {
      const text = blocks
        .filter((block) => block.type === "text" && block.text)
        .map((block) => block.text)
        .join(" ");
      return failure(
        "tool_execution_error",
        text
          ? `The app refused: ${bounded(text)}`
          : "The app refused the call.",
      );
    }
    return resultOf(blocks);
  } catch (cause) {
    if (cause instanceof StreamableHTTPError && cause.code === 401)
      return failure(
        "authentication_error",
        "The app refused Warden's token. Replace it in the Warden dashboard.",
      );
    if (signal.aborted)
      return failure(
        "tool_execution_error",
        `The app did not answer within ${call.timeoutMs / 1000}s.`,
      );
    return failure(
      "tool_execution_error",
      `MCP request failed${cause instanceof Error && cause.message ? `: ${bounded(cause.message)}` : "."}`,
    );
  } finally {
    await client.close().catch(() => {});
  }
}
