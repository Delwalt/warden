import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CustomAppError,
  deleteCustomApp,
  idFromName,
  isCustomApp,
  saveCustomApp,
} from "./custom";
import { appDefinitionDirectories } from "./directories";
import { importMcpTools } from "./mcp-import";
import { loadAppRegistry } from "./registry";

function definition(id: string, tool = `${id}_ping`) {
  return {
    id,
    metadata: {
      name: "Pinger",
      description: "Pings.",
      icon: "plug",
      version: "1",
    },
    authentication: { type: "none" },
    tools: [
      {
        name: tool,
        description: "Ping.",
        parameters: {},
        execution: { method: "GET", url: "https://ping.example.com/" },
      },
    ],
  };
}

describe("custom apps", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "warden-custom-"));
    process.env.WARDEN_CUSTOM_APPS_DIR = join(directory, "custom-apps");
  });

  afterEach(() => {
    delete process.env.WARDEN_CUSTOM_APPS_DIR;
    rmSync(directory, { recursive: true, force: true });
  });

  it("saves a definition where the registry finds it, and removes it", async () => {
    await saveCustomApp(definition("pinger"));
    expect(isCustomApp("pinger")).toBe(true);
    const { registry, errors } = await loadAppRegistry(
      appDefinitionDirectories(),
    );
    expect(errors).toEqual([]);
    expect(registry.getTool("pinger_ping")?.appId).toBe("pinger");

    await deleteCustomApp("pinger");
    expect(isCustomApp("pinger")).toBe(false);
  });

  it("replaces a custom app saved again under the same id", async () => {
    await saveCustomApp(definition("pinger"));
    await saveCustomApp(definition("pinger", "pinger_pong"));
    const { registry } = await loadAppRegistry(appDefinitionDirectories());
    expect(registry.getApp("pinger")?.tools.map((tool) => tool.name)).toEqual([
      "pinger_pong",
    ]);
  });

  it("refuses an invalid definition with the reason", async () => {
    await expect(saveCustomApp({ id: "Bad" })).rejects.toThrow(/id/u);
  });

  it("refuses to shadow a built-in app or take its tool names", async () => {
    await expect(saveCustomApp(definition("gmail"))).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      saveCustomApp(definition("mail", "gmail_send")),
    ).rejects.toBeInstanceOf(CustomAppError);
  });

  it("never touches a path outside the custom folder", async () => {
    await expect(deleteCustomApp("../apps/gmail")).rejects.toMatchObject({
      status: 404,
    });
    expect(isCustomApp("gmail")).toBe(false);
  });

  it("derives an id from a display name", () => {
    expect(idFromName("Linear (work)")).toBe("linear_work");
    expect(idFromName("42 Things")).toBe("things");
  });
});

describe("importMcpTools", () => {
  it("prefixes names, fills missing descriptions and names what it skipped", () => {
    const { tools, skipped } = importMcpTools(
      [
        {
          name: "createIssue",
          inputSchema: {
            type: "object",
            properties: { title: { type: "string" } },
            required: ["title"],
          },
        },
        {
          name: "search",
          description: "Search.",
          inputSchema: {
            type: "object",
            properties: { filter: { anyOf: [], description: "Filter" } },
          },
        },
      ],
      "https://mcp.example.com/mcp",
      "linear_",
    );
    expect(tools).toEqual([
      expect.objectContaining({
        name: "linear_createissue",
        description: "createIssue",
        parameters: {
          title: { type: "string", description: "title", required: true },
        },
        execution: {
          mcp: { url: "https://mcp.example.com/mcp", tool: "createIssue" },
        },
      }),
    ]);
    expect(skipped).toEqual([
      "search.filter: anyOf/oneOf/allOf cannot be expressed",
    ]);
  });
});
