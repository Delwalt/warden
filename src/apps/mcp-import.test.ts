import { describe, expect, it } from "vitest";
import { toolsFromMcp } from "./mcp-import";

const URL = "http://docs:3000/api/mcp";

describe("toolsFromMcp", () => {
  it("maps parameters, files and read-only, keeping hand-set marks", () => {
    const [tool] = toolsFromMcp(
      [
        {
          name: "docs_update",
          description: "Update",
          annotations: { readOnlyHint: false },
          inputSchema: {
            type: "object",
            required: ["id", "file"],
            properties: {
              id: { type: "string", description: "Id" },
              file: {
                type: "object",
                description: "File",
                properties: {
                  name: { type: "string" },
                  mimeType: { type: "string" },
                  data: { type: "string" },
                },
              },
              fields: { type: "object", description: "Free-form fields" },
              rows: {
                type: "array",
                items: { type: "object" },
                description: "Rows",
              },
              kind: { type: "string", enum: ["a", "b"], description: "Kind" },
            },
          },
        },
      ],
      URL,
      [
        {
          name: "docs_update",
          approval: "required",
          parameters: { fields: { sensitive: true } },
        },
      ],
    );
    expect(tool).toEqual({
      name: "docs_update",
      description: "Update",
      approval: "required",
      parameters: {
        id: { type: "string", description: "Id", required: true },
        file: {
          type: "object",
          format: "file",
          description: "File",
          required: true,
        },
        fields: {
          type: "object",
          description: "Free-form fields",
          sensitive: true,
        },
        rows: { type: "array", items: { type: "object" }, description: "Rows" },
        kind: { type: "string", enum: ["a", "b"], description: "Kind" },
      },
      execution: { mcp: { url: URL, tool: "docs_update" } },
    });
  });

  it("refuses structure Warden cannot validate", () => {
    const withProperty = (schema: object) => () =>
      toolsFromMcp(
        [
          {
            name: "docs_x",
            description: "X",
            inputSchema: {
              type: "object",
              properties: { p: { description: "P", ...schema } },
            },
          },
        ],
        URL,
        [],
      );
    expect(
      withProperty({ type: "object", properties: { a: { type: "string" } } }),
    ).toThrow(/docs_x\.p/);
    expect(withProperty({ anyOf: [{ type: "string" }] })).toThrow(/anyOf/);
    expect(
      withProperty({
        type: "array",
        items: { type: "object", properties: { a: {} } },
      }),
    ).toThrow(/structured/);
  });
});
