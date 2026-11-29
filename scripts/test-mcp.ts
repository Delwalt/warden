import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";

const baseUrl =
  process.env.MCP_BASE_URL ??
  process.env.PLAYWRIGHT_BASE_URL ??
  "http://127.0.0.1:3000";
const endpoint = new URL("/mcp", baseUrl);
const client = new Client({ name: "warden-smoke-test", version: "0.1.0" });
const apiKey = process.env.WARDEN_API_KEY;
if (!apiKey) throw new Error("WARDEN_API_KEY is required");
const transport = new StreamableHTTPClientTransport(endpoint, {
  requestInit: { headers: { authorization: `Bearer ${apiKey}` } },
});

async function main(): Promise<void> {
  try {
    await client.connect(transport);
    const result = await client.listTools();
    z.object({ tools: z.array(z.unknown()).min(1) }).parse(result);
    console.log("MCP initialize and tools/list passed");
  } finally {
    await client.close();
  }
}

void main();
