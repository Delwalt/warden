import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAppRegistry } from "./registry";

const cleanup: string[] = [];

async function definitionsDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "-qa-"));
  cleanup.push(path);
  return path;
}

async function save(path: string, file: string, value: unknown): Promise<void> {
  await writeFile(join(path, file), JSON.stringify(value), "utf8");
}

function app(id: string, toolName: string) {
  return {
    id,
    metadata: {
      name: `QA ${id}`,
      description: "QA fixture",
      icon: "flask-conical",
      version: "1.0.0",
    },
    authentication: {
      type: "apiKey",
      location: "header",
      name: "X-QA-Key",
    },
    tools: [
      {
        name: toolName,
        description: "Exercise the app contract",
        parameters: {
          count: {
            type: "integer",
            description: "Requested item count",
            required: true,
          },
        },
        execution: {
          method: "POST",
          url: "https://qa.invalid/items",
          headers: { "X-QA-Key": "{{auth}}" },
          body: { count: "{{parameters.count}}" },
        },
      },
    ],
  };
}

afterEach(async () => {
  delete process.env.WARDEN_TEST_QA_SECRET;
  await Promise.all(
    cleanup.splice(0).map((path) => rm(path, { recursive: true })),
  );
});

describe("app definition acceptance", () => {
  it("discovers a new definition on reload and exposes only its declarative contract", async () => {
    const path = await definitionsDirectory();
    const secret = "-unique-secret-value";
    process.env.WARDEN_TEST_QA_SECRET = secret;

    const beforeRestart = await loadAppRegistry(path);
    expect(beforeRestart.registry.getApp("qa_app")).toBeUndefined();

    await save(path, "qa-app.json", app("qa_app", "qa_create"));
    const afterRestart = await loadAppRegistry(path);
    const exposed = {
      app: afterRestart.registry.getApp("qa_app"),
      tool: afterRestart.registry.getTool("qa_create"),
      errors: afterRestart.errors,
    };

    expect(exposed).toMatchObject({
      app: {
        metadata: { name: "QA qa_app", version: "1.0.0" },
        authentication: { type: "apiKey", name: "X-QA-Key" },
      },
      tool: {
        appId: "qa_app",
        tool: {
          parameters: { count: { type: "integer", required: true } },
          execution: { method: "POST", url: "https://qa.invalid/items" },
        },
      },
      errors: [],
    });
    expect(JSON.stringify(exposed)).not.toContain(secret);
  });

  it("keeps valid apps while rejecting malformed, invalid, and ambiguous definitions deterministically", async () => {
    const path = await definitionsDirectory();
    await save(path, "valid.json", app("valid_app", "valid_tool"));
    await writeFile(join(path, "malformed.json"), "{ broken", "utf8");
    await save(path, "bad-parameter.json", {
      ...app("bad_parameter", "bad_parameter_tool"),
      tools: [
        {
          ...app("x", "x_tool").tools[0],
          name: "bad_parameter_tool",
          parameters: {
            values: { type: "array", description: "Missing item type" },
          },
        },
      ],
    });
    await save(path, "duplicate-z.json", app("duplicate_app", "z_tool"));
    await save(path, "duplicate-a.json", app("duplicate_app", "a_tool"));
    const repeatedTool = app("repeated_tool_app", "same_tool");
    repeatedTool.tools.push(structuredClone(repeatedTool.tools[0]));
    await save(path, "repeated-tool.json", repeatedTool);

    const first = await loadAppRegistry(path);
    const second = await loadAppRegistry(path);

    expect(first.registry.listApps().map(({ id }) => id)).toEqual([
      "valid_app",
    ]);
    expect(first.registry.getTool("valid_tool")?.appId).toBe("valid_app");
    expect(first.registry.getApp("duplicate_app")).toBeUndefined();
    expect(first.registry.getApp("repeated_tool_app")).toBeUndefined();
    expect(first.errors).toEqual(second.errors);

    const diagnostics = first.errors
      .map(({ source, message }) => `${source}: ${message}`)
      .join("\n");
    expect(diagnostics).toMatch(/malformed\.json: invalid JSON/u);
    expect(diagnostics).toMatch(
      /bad-parameter\.json: .*parameters\.values\.items/u,
    );
    expect(diagnostics).toMatch(
      /duplicate-a\.json: .*duplicate app id 'duplicate_app'.*duplicate-a\.json.*duplicate-z\.json/u,
    );
    expect(diagnostics).toMatch(
      /repeated-tool\.json: .*tools\.1\.name: duplicate tool name: same_tool/u,
    );
  });
});
