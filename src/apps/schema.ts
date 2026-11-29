import { z } from "zod";
import { isAllowedRequestUrl } from "../lib/egress";

const identifierSchema = z
  .string()
  .min(1)
  .regex(/^[a-z][a-z0-9_-]*$/u, "must be a lowercase identifier");

const parameterIdentifierSchema = z
  .string()
  .min(1)
  .regex(
    /^[a-z][A-Za-z0-9_]*$/u,
    "must begin with a lowercase letter and contain only letters, numbers, or underscores",
  );

const scalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const parameterSchema = z
  .object({
    type: z.enum(["string", "number", "integer", "boolean", "array", "object"]),
    description: z.string().min(1),
    required: z.boolean().default(false),
    enum: z.array(scalarSchema).min(1).optional(),
    // Models produce bad base64 (and `"test"` is valid base64), so agents send
    // plain text, humans approve plain text, and Warden encodes last.
    encoding: z.literal("base64").optional(),
    // Gitea reads `agent/fix` as two segments and 404s like a missing repo.
    segment: z.literal(true).optional(),
    // A model asked for base64 produces it wrong, so the runtime swaps in the file.
    format: z.literal("file").optional(),
    sensitive: z.literal(true).optional(),
    items: z
      .object({
        type: z.enum(["string", "number", "integer", "boolean", "object"]),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((parameter, context) => {
    for (const field of ["encoding", "segment"] as const) {
      if (parameter[field] && parameter.type !== "string") {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: "is only allowed when type is string",
        });
      }
    }
    if (parameter.format === "file" && parameter.type !== "object") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["format"],
        message: "file is only allowed when type is object",
      });
    }
    if (parameter.type === "array" && !parameter.items) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["items"],
        message: "is required when type is array",
      });
    }
    if (parameter.type !== "array" && parameter.items) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["items"],
        message: "is only allowed when type is array",
      });
    }
  });

export function oauthCallbackUrl(): string {
  const base = process.env.WARDEN_PUBLIC_URL ?? "http://localhost:3000";
  return `${base.replace(/\/+$/u, "")}/api/oauth/callback`;
}

const templateValueSchema = z.string().min(1);
const stringMapSchema = z.record(z.string().min(1), templateValueSchema);

export { isAllowedRequestUrl };

const requestUrlSchema = z
  .string()
  .url()
  .refine((url) => isAllowedRequestUrl(url), {
    message:
      "must use https, or http only to a private address (localhost, a private or Tailscale IP, .local, or a single-label name such as a Docker service); never link-local",
  });

export const httpExecutionSchema = z
  .object({
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    url: requestUrlSchema,
    headers: stringMapSchema.optional(),
    query: stringMapSchema.optional(),
    body: z.unknown().optional(),
    // An allowlist, so fields a provider adds later do not flood the agent.
    // Field paths stay the key, so `owner.login` and `login` never collide.
    select: z
      .object({
        items: z.string().min(1).optional(),
        fields: z.array(z.string().min(1)).min(1),
      })
      .strict()
      .optional(),
  })
  .strict();

export const mcpExecutionSchema = z
  .object({
    mcp: z
      .object({
        url: requestUrlSchema,
        // MCP allows any case and dots here; only the Warden-side name must be an identifier.
        tool: z.string().min(1).max(128),
        readOnly: z.boolean().default(false),
        unattended: z.boolean().default(false),
      })
      .strict(),
  })
  .strict();

const tokenHelp = {
  help: z.string().min(1).optional(),
  helpUrl: z.string().url().optional(),
};

export const authenticationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }).strict(),
  // No `env` here: a credential lives only in the vault, where the dashboard
  // can see, rotate and report it.
  z
    .object({
      type: z.literal("apiKey"),
      location: z.enum(["header", "query"]),
      name: z.string().min(1),
      ...tokenHelp,
    })
    .strict(),
  // Bearer definitions place {{auth}} themselves: Gitea wants `token`, others `Bearer`.
  z.object({ type: z.literal("bearer"), ...tokenHelp }).strict(),
  // Google issues no refresh token without access_type=offline, hence authorizationParams.
  z
    .object({
      type: z.literal("oauth2"),
      authorizationUrl: z.string().url(),
      tokenUrl: z.string().url(),
      scopes: z.array(z.string().min(1)).default([]),
      authorizationParams: z
        .record(z.string().min(1), z.string().min(1))
        .default({}),
      redirectUri: z.string().url().default(oauthCallbackUrl),
      // So a refresh token Warden decided not to keep does not outlive the decision.
      revocationUrl: z.string().url().optional(),
      pkce: z.boolean().default(false),
      tokenEndpointAuth: z
        .enum(["client_secret_post", "client_secret_basic"])
        .default("client_secret_post"),
      // Merged into any existing value: Google needs `prompt=consent` for a refresh token.
      accountChooser: z
        .object({ param: z.string().min(1), value: z.string().min(1) })
        .strict()
        .optional(),
    })
    .strict(),
]);

// Tool URLs are written against `default`, so the first connection sends
// exactly the requests it always did.
const connectionFieldSchema = z
  .object({
    type: z.literal("baseUrl"),
    label: z.string().min(1),
    help: z.string().min(1).optional(),
    default: z.string().url(),
  })
  .strict();

const identitySchema = z
  .object({
    method: z.enum(["GET", "POST"]),
    url: z.string().url(),
    headers: stringMapSchema.optional(),
    show: z.string().min(1),
    key: z.string().min(1),
  })
  .strict();

export const appDefinitionSchema = z
  .object({
    id: identifierSchema,
    metadata: z
      .object({
        name: z.string().min(1),
        description: z.string().min(1),
        icon: z.string().min(1),
        version: z.string().min(1),
        homepage: z.string().url().optional(),
        cost: z.string().min(1).optional(),
      })
      .strict(),
    authentication: authenticationSchema,
    connection: z
      .object({
        fields: z
          .record(parameterIdentifierSchema, connectionFieldSchema)
          .default({}),
      })
      .strict()
      .optional(),
    identity: identitySchema.optional(),
    // Declared where an app's id does not spell it (`status-board` → `status_`).
    toolPrefix: z
      .string()
      .regex(
        /^[a-z][a-z0-9_]*_$/u,
        "must be a lowercase identifier ending in an underscore",
      )
      .optional(),
    tools: z
      .array(
        z
          .object({
            name: identifierSchema,
            description: z.string().min(1),
            // An intrinsic floor: policy can still deny, but never allow without a human.
            approval: z.literal("required").optional(),
            // Provider parameter names are often camelCase (Gmail's maxResults).
            parameters: z.record(parameterIdentifierSchema, parameterSchema),
            execution: z.union([httpExecutionSchema, mcpExecutionSchema]),
          })
          .strict(),
      )
      .min(1),
  })
  .strict()
  .superRefine((definition, context) => {
    const prefix = definition.toolPrefix;
    if (prefix) {
      definition.tools.forEach((tool, index) => {
        if (!tool.name.startsWith(prefix) || tool.name === prefix) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["tools", index, "name"],
            message: `must start with the toolPrefix ${prefix}`,
          });
        }
      });
    }
    const auth = definition.authentication.type;
    definition.tools.forEach((tool, index) => {
      if ("mcp" in tool.execution && auth !== "bearer" && auth !== "none") {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["tools", index, "execution"],
          message: "an MCP tool needs bearer or no authentication",
        });
      }
    });
    const seen = new Set<string>();
    definition.tools.forEach((tool, index) => {
      if (seen.has(tool.name)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["tools", index, "name"],
          message: `duplicate tool name: ${tool.name}`,
        });
      }
      seen.add(tool.name);
    });
  });

export type AppDefinition = z.infer<typeof appDefinitionSchema>;
export type AppMetadata = AppDefinition["metadata"];
export type AppToolDefinition = AppDefinition["tools"][number];
export type HttpExecution = z.infer<typeof httpExecutionSchema>;
export type McpExecution = z.infer<typeof mcpExecutionSchema>["mcp"];

export const isUnattendedSafe = (tool: AppToolDefinition) =>
  "mcp" in tool.execution
    ? tool.execution.mcp.readOnly && tool.execution.mcp.unattended
    : tool.execution.method === "GET";

export const isReadOnly = (tool: AppToolDefinition) =>
  "mcp" in tool.execution
    ? tool.execution.mcp.readOnly
    : tool.execution.method === "GET";
