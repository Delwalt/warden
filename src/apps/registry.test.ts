import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAppRegistry } from "./registry";

const directories: string[] = [];

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "warden-apps-"));
  directories.push(path);
  return path;
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true })),
  );
});

function definition(id = "calendar", tool = "calendar_list") {
  return {
    id,
    metadata: {
      name: "Calendar",
      description: "Calendar operations",
      icon: "calendar",
      version: "1.0.0",
    },
    authentication: {
      type: "apiKey",
      location: "header",
      name: "Authorization",
    },
    tools: [
      {
        name: tool,
        description: "List calendar events",
        parameters: {
          limit: {
            type: "integer",
            description: "Maximum events",
            required: false,
          },
          tags: {
            type: "array",
            description: "Event tags",
            required: false,
            items: { type: "string" },
          },
        },
        execution: {
          method: "GET",
          url: "https://calendar.example.test/v1/events",
          headers: { Authorization: "Bearer {{auth}}" },
          query: { limit: "{{parameters.limit}}" },
        },
      },
    ],
  };
}

async function writeDefinition(path: string, name: string, value: unknown) {
  await writeFile(join(path, name), JSON.stringify(value), "utf8");
}

describe("loadAppRegistry", () => {
  it("loads metadata, authentication declarations, and validated tool contracts", async () => {
    const path = await directory();
    await writeDefinition(path, "calendar.json", definition());

    const { registry, errors } = await loadAppRegistry(path);

    expect(errors).toEqual([]);
    expect(registry.getApp("calendar")).toMatchObject({
      id: "calendar",
      metadata: { name: "Calendar", version: "1.0.0" },
      authentication: { type: "apiKey", name: "Authorization" },
    });
    expect(registry.getTool("calendar_list")).toMatchObject({
      appId: "calendar",
      tool: {
        execution: { method: "GET", url: expect.stringContaining("/events") },
      },
    });
  });

  it("reports source and field errors while retaining valid definitions", async () => {
    const path = await directory();
    await writeDefinition(path, "valid.json", definition());
    await writeDefinition(path, "metadata.json", {
      ...definition("bad-meta"),
      metadata: {},
    });
    await writeDefinition(path, "auth.json", {
      ...definition("bad-auth"),
      authentication: { type: "apiKey" },
    });
    await writeDefinition(path, "tool.json", {
      ...definition("bad-tool"),
      tools: [{ name: "x" }],
    });
    await writeFile(join(path, "malformed.json"), "{ nope", "utf8");

    const { registry, errors } = await loadAppRegistry(path);

    expect(registry.getApp("calendar")).toBeDefined();
    expect(registry.getApp("bad-meta")).toBeUndefined();
    expect(errors).toHaveLength(4);
    expect(
      errors.map((error) => `${error.source}: ${error.message}`).join("\n"),
    ).toMatch(/metadata\.name|required|invalid JSON|authentication/u);
  });

  it("rejects every duplicate app id with deterministic diagnostics", async () => {
    const path = await directory();
    await writeDefinition(path, "z.json", definition("same", "tool_z"));
    await writeDefinition(path, "a.json", definition("same", "tool_a"));

    const first = await loadAppRegistry(path);
    const second = await loadAppRegistry(path);

    expect(first.registry.getApp("same")).toBeUndefined();
    expect(first.errors).toEqual(second.errors);
    expect(first.errors).toHaveLength(2);
    expect(first.errors[0]?.message).toContain("a.json");
    expect(first.errors[0]?.message).toContain("z.json");
  });

  it("rejects duplicate tools within one app and across apps", async () => {
    const path = await directory();
    const internal = definition("internal", "same_tool");
    internal.tools.push(structuredClone(internal.tools[0]));
    await writeDefinition(path, "internal.json", internal);
    await writeDefinition(path, "one.json", definition("one", "shared_tool"));
    await writeDefinition(path, "two.json", definition("two", "shared_tool"));

    const { registry, errors } = await loadAppRegistry(path);

    expect(registry.listApps()).toEqual([]);
    expect(errors.map(({ message }) => message).join("\n")).toContain(
      "duplicate tool name: same_tool",
    );
    expect(errors.map(({ message }) => message).join("\n")).toContain(
      "duplicate tool name 'shared_tool'",
    );
  });

  it("refuses a definition that points at an environment secret at all", async () => {
    // Secrets live only in the vault; a second home is one the console can't see.
    const path = await directory();
    const sentinel = "WARDEN_TEST_SENTINEL_DO_NOT_LEAK";
    process.env.CALENDAR_TEST_SECRET = sentinel;
    const withEnv = definition();
    (withEnv.authentication as Record<string, unknown>).env =
      "CALENDAR_TEST_SECRET";
    await writeDefinition(path, "calendar.json", withEnv);

    const result = await loadAppRegistry(path);

    expect(result.registry.getApp("calendar")).toBeUndefined();
    expect(result.errors[0]?.message).toContain("env");
    expect(JSON.stringify(result)).not.toContain(sentinel);
    delete process.env.CALENDAR_TEST_SECRET;
  });
});

describe("OAuth callback", () => {
  afterEach(() => {
    delete process.env.WARDEN_PUBLIC_URL;
  });

  it("is built from the server's public URL when a definition names none", async () => {
    process.env.WARDEN_PUBLIC_URL = "https://warden.example.com/";
    const { registry } = await loadAppRegistry("./apps");
    expect(registry.getApp("gmail")?.authentication).toMatchObject({
      redirectUri: "https://warden.example.com/api/oauth/callback",
    });
  });

  it("treats a missing custom-apps folder as empty", async () => {
    const { errors } = await loadAppRegistry(["./apps", "./no-such-folder"]);
    expect(errors).toEqual([]);
  });
});
