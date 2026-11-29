type JsonSchema = {
  type?: string;
  description?: string;
  enum?: (string | number | boolean | null)[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  anyOf?: unknown;
  oneOf?: unknown;
  allOf?: unknown;
};

export type McpTool = {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean };
};

type Parameter = Record<string, unknown>;
type ExistingTool = {
  name: string;
  approval?: string;
  parameters?: Record<string, { sensitive?: boolean }>;
};

const SCALARS = new Set(["string", "number", "integer", "boolean"]);
const isFileShape = (schema: JsonSchema) =>
  Object.keys(schema.properties ?? {})
    .sort()
    .join() === "data,mimeType,name";

// Structure Warden cannot validate is refused, so a re-import never silently loosens a tool.
function parameterOf(
  tool: string,
  name: string,
  schema: JsonSchema,
  required: boolean,
): Parameter {
  const where = `${tool}.${name}`;
  if (schema.anyOf || schema.oneOf || schema.allOf)
    throw new Error(`${where}: anyOf/oneOf/allOf cannot be expressed`);
  if (!schema.description) throw new Error(`${where}: needs a description`);
  const base = {
    description: schema.description,
    ...(required ? { required: true } : {}),
  };
  if (schema.type === "object") {
    if (isFileShape(schema)) return { type: "object", format: "file", ...base };
    if (schema.properties && Object.keys(schema.properties).length)
      throw new Error(
        `${where}: an object with its own properties cannot be expressed`,
      );
    return { type: "object", ...base };
  }
  if (schema.type === "array") {
    const items = schema.items;
    if (!items?.type) throw new Error(`${where}: array items need a type`);
    if (
      items.type === "object" &&
      items.properties &&
      Object.keys(items.properties).length
    )
      throw new Error(
        `${where}: array of structured objects cannot be expressed`,
      );
    if (items.type !== "object" && !SCALARS.has(items.type))
      throw new Error(`${where}: array items of type ${items.type}`);
    return { type: "array", items: { type: items.type }, ...base };
  }
  if (!schema.type || !SCALARS.has(schema.type))
    throw new Error(`${where}: type ${schema.type ?? "missing"}`);
  return {
    type: schema.type,
    ...(schema.enum ? { enum: schema.enum } : {}),
    ...base,
  };
}

export function toolsFromMcp(
  tools: McpTool[],
  url: string,
  existing: ExistingTool[],
) {
  const before = new Map(existing.map((tool) => [tool.name, tool]));
  return tools.map((tool) => {
    const kept = before.get(tool.name);
    const required = new Set(tool.inputSchema.required ?? []);
    const parameters = Object.fromEntries(
      Object.entries(tool.inputSchema.properties ?? {}).map(
        ([name, schema]) => {
          const parameter = parameterOf(
            tool.name,
            name,
            schema,
            required.has(name),
          );
          return [
            name,
            kept?.parameters?.[name]?.sensitive
              ? { ...parameter, sensitive: true }
              : parameter,
          ];
        },
      ),
    );
    if (!tool.description) throw new Error(`${tool.name}: needs a description`);
    return {
      name: tool.name,
      description: tool.description,
      ...(kept?.approval ? { approval: kept.approval } : {}),
      parameters,
      execution: {
        mcp: {
          url,
          tool: tool.name,
          ...(tool.annotations?.readOnlyHint ? { readOnly: true } : {}),
        },
      },
    };
  });
}

const MAX_TOOL_NAME = 64;

function withDescriptions(tool: McpTool): McpTool {
  const properties = Object.fromEntries(
    Object.entries(tool.inputSchema.properties ?? {}).map(([name, schema]) => [
      name,
      { ...schema, description: schema.description || name },
    ]),
  );
  return {
    ...tool,
    description: tool.description || tool.name,
    inputSchema: { ...tool.inputSchema, properties },
  };
}

export function toolNameFromMcp(prefix: string, name: string): string {
  return `${prefix}${name.toLowerCase().replace(/[^a-z0-9_]+/gu, "_")}`;
}

// Inexpressible tools are named, not fatal, so one exotic schema does not block the server.
export function importMcpTools(
  tools: McpTool[],
  url: string,
  prefix: string,
): { tools: ReturnType<typeof toolsFromMcp>; skipped: string[] } {
  const kept: ReturnType<typeof toolsFromMcp> = [];
  const skipped: string[] = [];
  for (const tool of tools) {
    const name = toolNameFromMcp(prefix, tool.name);
    if (name.length > MAX_TOOL_NAME) {
      skipped.push(`${tool.name}: the name is too long`);
    } else if (kept.some((each) => each.name === name)) {
      skipped.push(`${tool.name}: clashes with another tool's name`);
    } else {
      try {
        const [converted] = toolsFromMcp([withDescriptions(tool)], url, []);
        kept.push({ ...converted!, name });
      } catch (error) {
        skipped.push(error instanceof Error ? error.message : String(error));
      }
    }
  }
  return { tools: kept, skipped };
}
