import { z } from "zod";
import { guardedFetch } from "../lib/egress";
import type { AppToolDefinition, RegisteredApp } from "../apps";
import {
  isAllowedRequestUrl,
  isReadOnly,
  isUnattendedSafe,
} from "../apps/schema";
import { callMcpTool } from "./mcp-call";
import { defaultSlugOf, toolNameFor } from "../connections/naming";
import type {
  Integration,
  IntegrationAuthType,
  IntegrationCredentials,
  IntegrationResult,
  IntegrationTool,
} from "./types";

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

function inputSchema(tool: AppToolDefinition): Record<string, unknown> {
  const properties = Object.fromEntries(
    Object.entries(tool.parameters).map(([name, parameter]) => [
      name,
      parameter.format === "file"
        ? {
            type: "string",
            format: "media_id",
            description: parameter.description,
          }
        : {
            type: parameter.type,
            description: parameter.description,
            ...(parameter.enum ? { enum: parameter.enum } : {}),
            ...(parameter.items ? { items: parameter.items } : {}),
          },
    ]),
  );
  const required = Object.entries(tool.parameters)
    .filter(([, parameter]) => parameter.required)
    .map(([name]) => name);
  return {
    type: "object",
    properties,
    additionalProperties: false,
    ...(required.length ? { required } : {}),
  };
}

function typeMatches(value: unknown, type: string): boolean {
  if (type === "array") return Array.isArray(value);
  if (type === "object")
    return typeof value === "object" && value !== null && !Array.isArray(value);
  if (type === "integer")
    return typeof value === "number" && Number.isInteger(value);
  return typeof value === type;
}

export function isFileValue(
  value: unknown,
): value is { name: string; mimeType: string; data: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const file = value as Record<string, unknown>;
  return (
    typeof file.name === "string" &&
    typeof file.mimeType === "string" &&
    typeof file.data === "string" &&
    /^[A-Za-z0-9+/]*={0,2}$/u.test(file.data)
  );
}

function validateParameters(
  tool: AppToolDefinition,
  parameters: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false } {
  if (
    typeof parameters !== "object" ||
    parameters === null ||
    Array.isArray(parameters)
  )
    return { ok: false };
  const value = parameters as Record<string, unknown>;
  // Object.hasOwn, not `in`: `in` walks the prototype chain, so inherited
  // names (constructor, toString, __proto__) would pass the allowlist and reach
  // a proxied MCP server as undeclared arguments.
  if (Object.keys(value).some((name) => !Object.hasOwn(tool.parameters, name)))
    return { ok: false };
  // Copied, not mutated: the caller's object is the approval record the human
  // read, and encoding in place would rewrite what they consented to.
  const encoded: Record<string, unknown> = { ...value };
  for (const [name, definition] of Object.entries(tool.parameters)) {
    const parameter = value[name];
    if (parameter === undefined) {
      if (definition.required) return { ok: false };
      continue;
    }
    if (!typeMatches(parameter, definition.type)) return { ok: false };
    if (definition.format === "file" && !isFileValue(parameter))
      return { ok: false };
    // Encoded last on purpose: policy, approvals and the ledger see plain text.
    if (definition.encoding === "base64")
      encoded[name] = Buffer.from(parameter as string, "utf8").toString(
        "base64",
      );
    if (definition.enum && !definition.enum.includes(parameter as never))
      return { ok: false };
    if (
      definition.type === "array" &&
      definition.items &&
      !(parameter as unknown[]).every((item) =>
        typeMatches(item, definition.items!.type),
      )
    )
      return { ok: false };
  }
  return { ok: true, value: encoded };
}

// Must match `parameterIdentifierSchema` in ../apps/schema.ts, or unmatched
// placeholders reach the provider verbatim.
const PARAMETER_NAME = "[a-z][A-Za-z0-9_]*";
const EXACT_TEMPLATE = new RegExp(
  `^\\{\\{(auth|parameters\\.(${PARAMETER_NAME}))\\}\\}$`,
  "u",
);
const INLINE_TEMPLATE = new RegExp(
  `\\{\\{(auth|parameters\\.(${PARAMETER_NAME}))\\}\\}`,
  "gu",
);
const URL_TEMPLATE = new RegExp(
  `\\{\\{parameters\\.(${PARAMETER_NAME})\\}\\}`,
  "gu",
);

function templateValue(
  value: string,
  parameters: Record<string, unknown>,
  accessToken: string,
): unknown {
  const exact = EXACT_TEMPLATE.exec(value);
  if (exact) return exact[1] === "auth" ? accessToken : parameters[exact[2]!];
  return value.replace(INLINE_TEMPLATE, (_match, key, name) =>
    String(key === "auth" ? accessToken : parameters[name]),
  );
}

// A leftover placeholder earns a provider error that reads like a credential
// problem, so it is refused here instead.
function unresolved(value: unknown): boolean {
  if (typeof value === "string") return value.includes("{{");
  if (Array.isArray(value)) return value.some(unresolved);
  if (value && typeof value === "object")
    return Object.values(value).some(unresolved);
  return false;
}

function materialize(
  value: unknown,
  parameters: Record<string, unknown>,
  accessToken: string,
): JsonValue | undefined {
  if (typeof value === "string")
    return templateValue(value, parameters, accessToken) as
      | JsonValue
      | undefined;
  if (Array.isArray(value)) {
    return value
      .map((item) => materialize(item, parameters, accessToken))
      .filter((item): item is JsonValue => item !== undefined);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .map(
          ([key, item]) =>
            [key, materialize(item, parameters, accessToken)] as const,
        )
        .filter(([, item]) => item !== undefined),
    ) as { [key: string]: JsonValue };
  }
  return value as JsonValue;
}

// Definitions write their own scheme word around `{{auth}}`: Gitea wants
// `token <secret>`, everyone else `Bearer <secret>`.
function secretFrom(
  credentials: IntegrationCredentials | null | undefined,
): string | null {
  if (!credentials) return null;
  if (credentials.type === "oauth2") return credentials.accessToken ?? null;
  return credentials.token || null;
}

/**
 * Null when a parameter would climb out of the declared path: `encodeURIComponent`
 * leaves `.` alone, and `new URL()` resolves `..` into a request no policy saw.
 * `{{auth}}` is unavailable here on purpose: paths end up in access logs.
 */
function templateUrl(
  url: string,
  parameters: Record<string, unknown>,
  definitions: AppToolDefinition["parameters"],
): string | null {
  let escaped = false;
  const templated = url.replace(URL_TEMPLATE, (match, name: string) => {
    const value = parameters[name];
    if (value === undefined || value === null) return match;
    const encoded = encodeURIComponent(String(value));
    // Gitea's `{branch}` routes take one segment, so `agent/fix` must keep `%2F`.
    if (definitions[name]?.segment) {
      if (encoded === "." || encoded === "..") escaped = true;
      return encoded;
    }
    const withSlashes = encoded.replace(/%2F/gu, "/");
    if (
      withSlashes
        .split("/")
        .some((segment) => segment === "." || segment === "..")
    )
      escaped = true;
    return withSlashes;
  });
  return escaped ? null : templated;
}

// Capped because it lands in transcripts and the audit trail, and some
// providers echo whole documents back in their error bodies.
const PROVIDER_MESSAGE_LIMIT = 300;

function providerMessage(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const body = payload as Record<string, unknown>;
  const nested =
    typeof body.error === "object" && body.error !== null
      ? (body.error as Record<string, unknown>).message
      : undefined;
  const found = [body.message, body.error, body.detail, nested].find(
    (value): value is string =>
      typeof value === "string" && value.trim() !== "",
  );
  if (!found) return null;
  const text = found.trim().replace(/\s+/gu, " ");
  return text.length > PROVIDER_MESSAGE_LIMIT
    ? `${text.slice(0, PROVIDER_MESSAGE_LIMIT)}…`
    : text;
}

function error(
  code:
    | "authentication_error"
    | "invalid_parameters"
    | "tool_execution_error"
    | "unknown_tool",
  message: string,
): IntegrationResult<never> {
  return { ok: false, error: { code, message } };
}

// Short enough that tapping approve always gets an answer: a self-hosted app
// on a downed subnet never answers at all.
const PROVIDER_TIMEOUT_MS = 30_000;

export interface DefinitionIntegrationOptions {
  fetch?: typeof globalThis.fetch;
  connection?: {
    slug: string;
    name?: string;
    account?: string | null;
    config?: Record<string, string>;
    // A model choosing between two Gmail accounts does it from the descriptions.
    labelTools?: boolean;
  };
}

export class DefinitionIntegration implements Integration {
  readonly type: string;
  readonly appId: string;
  readonly grantAliases: readonly string[];
  readonly isFirstConnection: boolean;
  readonly connectionName: string;
  readonly account: string | null;
  readonly authType: IntegrationAuthType;
  private readonly request: typeof globalThis.fetch;
  private readonly app: RegisteredApp;
  private readonly config: Record<string, string>;
  private readonly labelTools: boolean;

  constructor(app: RegisteredApp, options: DefinitionIntegrationOptions = {}) {
    const slug = options.connection?.slug ?? app.id;
    this.type = slug;
    this.appId = app.id;
    this.isFirstConnection = !options.connection || slug === defaultSlugOf(app);
    this.connectionName = options.connection?.name ?? app.metadata.name;
    this.config = options.connection?.config ?? {};
    this.account = options.connection?.account ?? null;
    this.labelTools = options.connection?.labelTools ?? false;
    // Grants written before connections existed name the app, and can only
    // mean its first connection.
    this.grantAliases =
      slug === defaultSlugOf(app) && slug !== app.id ? [app.id] : [];
    this.app =
      !options.connection || slug === defaultSlugOf(app)
        ? app
        : {
            ...app,
            tools: app.tools.map((tool) => ({
              ...tool,
              name: toolNameFor(app, slug, tool.name),
            })),
          };
    this.authType = app.authentication.type === "oauth2" ? "oauth2" : "token";
    this.request = options.fetch ?? guardedFetch();
  }

  getTools(): readonly IntegrationTool[] {
    return this.app.tools.map((tool) => {
      const readOnly = isReadOnly(tool);
      const meta = {
        ...(isUnattendedSafe(tool) ? { "warden/unattendedSafe": true } : {}),
        "warden/app": this.appId,
        "warden/connection": this.type,
        "warden/connectionName": this.connectionName,
        ...(tool.approval === "required"
          ? { "warden/approvalRequired": true }
          : {}),
      };
      return {
        name: tool.name,
        description: this.labelTools
          ? `${this.connectionName}: ${tool.description}`
          : tool.description,
        ...(tool.approval ? { approval: tool.approval } : {}),
        ...(Object.values(tool.parameters).some((p) => p.sensitive)
          ? {
              sensitiveParameters: Object.entries(tool.parameters)
                .filter(([, p]) => p.sensitive)
                .map(([name]) => name),
            }
          : {}),
        parameters: z.unknown(),
        returns: z.unknown(),
        inputSchema: inputSchema(tool),
        outputSchema: {},
        ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
        ...(Object.keys(meta).length ? { _meta: meta } : {}),
      };
    });
  }

  /** Interface conformance only: refresh lives in `OAuthFlow.credentialsForUse`, which holds the client secret. */
  async refreshToken(
    credentials: IntegrationCredentials,
  ): Promise<IntegrationResult<IntegrationCredentials>> {
    return { ok: true, data: credentials };
  }

  async execute(
    toolName: string,
    parameters: unknown,
    credentials?: IntegrationCredentials | null,
  ): Promise<IntegrationResult> {
    const tool = this.app.tools.find(({ name }) => name === toolName);
    if (!tool) return error("unknown_tool", `Unknown tool: ${toolName}.`);
    return this.run(tool, parameters, credentials);
  }

  /** An error result here is how a pasted token that does not work is caught before it is saved. */
  async identify(
    credentials: IntegrationCredentials | null,
  ): Promise<IntegrationResult<{ show: string; key: string }> | null> {
    const identity = this.app.identity;
    if (!identity) return null;
    const result = await this.run(
      {
        name: `${this.type}_identity`,
        description: "Who this account is",
        parameters: {},
        execution: {
          method: identity.method,
          url: identity.url,
          ...(identity.headers ? { headers: identity.headers } : {}),
        },
      },
      {},
      credentials,
    );
    if (!result.ok) return result;
    const show = valueAt(result.data, identity.show);
    const key = valueAt(result.data, identity.key);
    if (
      (typeof show !== "string" && typeof show !== "number") ||
      (typeof key !== "string" && typeof key !== "number")
    )
      return error(
        "tool_execution_error",
        "The provider's answer did not say who this account is.",
      );
    return { ok: true, data: { show: String(show), key: String(key) } };
  }

  private rebased(url: string): string {
    for (const [name, field] of Object.entries(
      this.app.connection?.fields ?? {},
    )) {
      const own = this.config[name]?.replace(/\/+$/u, "");
      const base = field.default.replace(/\/+$/u, "");
      if (own && own !== base && url.startsWith(base))
        return own + url.slice(base.length);
    }
    return url;
  }

  private async run(
    tool: AppToolDefinition,
    parameters: unknown,
    credentials?: IntegrationCredentials | null,
  ): Promise<IntegrationResult> {
    const toolName = tool.name;
    const parsed = validateParameters(tool, parameters);
    if (!parsed.ok)
      return error("invalid_parameters", `Invalid parameters for ${toolName}.`);
    const authentication = this.app.authentication;
    const secret = secretFrom(credentials);
    if (authentication.type !== "none" && secret === null)
      return error(
        "authentication_error",
        `No stored credential for ${this.app.id}. Connect it in the Warden dashboard.`,
      );

    if ("mcp" in tool.execution) {
      const url = this.rebased(tool.execution.mcp.url);
      if (!isAllowedRequestUrl(url))
        return error(
          "tool_execution_error",
          `${toolName} would go to an address Warden does not send credentials to: https is required outside a private network.`,
        );
      return callMcpTool({
        url,
        tool: tool.execution.mcp.tool,
        arguments: parsed.value as Record<string, unknown>,
        token: secret,
        timeoutMs: PROVIDER_TIMEOUT_MS,
        fetch: this.request,
      });
    }

    const accessToken = secret ?? "";
    const execution = tool.execution;
    const headers = materialize(
      execution.headers ?? {},
      parsed.value,
      accessToken,
    ) as Record<string, string>;
    const query = materialize(
      execution.query ?? {},
      parsed.value,
      accessToken,
    ) as Record<string, string>;
    // Warden places apiKey secrets itself so a definition, which is public
    // shape, never becomes a place to paste a credential.
    if (authentication.type === "apiKey" && secret !== null) {
      if (authentication.location === "header")
        headers[authentication.name] = secret;
      else query[authentication.name] = secret;
    }

    const templatedUrl = templateUrl(
      this.rebased(execution.url),
      parsed.value,
      tool.parameters,
    );
    if (templatedUrl === null)
      return error(
        "invalid_parameters",
        `${toolName} was given a path parameter that leaves the endpoint its definition declares.`,
      );
    const body =
      execution.body === undefined
        ? undefined
        : materialize(execution.body, parsed.value, accessToken);

    if ([templatedUrl, headers, query, body].some(unresolved))
      return error(
        "invalid_parameters",
        `${toolName} references a parameter its definition does not declare.`,
      );

    // A connection's base URL is only known now, so the load-time check repeats.
    if (!isAllowedRequestUrl(templatedUrl))
      return error(
        "tool_execution_error",
        `${toolName} would go to an address Warden does not send credentials to: https is required outside a private network.`,
      );
    const url = new URL(templatedUrl);
    Object.entries(query).forEach(([name, value]) =>
      url.searchParams.set(name, value),
    );

    let response: Response;
    try {
      response = await this.request(url, {
        method: execution.method,
        headers: {
          accept: "application/json",
          ...headers,
          ...(execution.body === undefined
            ? {}
            : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
    } catch (cause) {
      return error(
        "tool_execution_error",
        cause instanceof Error && cause.name === "TimeoutError"
          ? `The provider did not answer within ${PROVIDER_TIMEOUT_MS / 1000}s.`
          : `Provider request failed${
              cause instanceof Error && cause.message
                ? `: ${cause.message}`
                : "."
            }`,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (
      !response.ok ||
      (typeof payload === "object" &&
        payload !== null &&
        "ok" in payload &&
        (payload as { ok?: unknown }).ok === false)
    ) {
      const detail = providerMessage(payload);
      return error(
        "tool_execution_error",
        `Provider returned an error (HTTP ${response.status})${
          detail ? `: ${detail}` : ""
        }`,
      );
    }
    return {
      ok: true,
      data: decodedContent(selected(payload, execution.select)),
    };
  }
}

/** GitHub and Gitea send file contents as base64, a third larger and unreadable to a model; binary stays as sent. */
export function decodedContent(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const file = value as Record<string, unknown>;
  if (file.encoding !== "base64" || typeof file.content !== "string")
    return value;
  try {
    const bytes = Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\u0000")) return value;
    return { ...file, encoding: "utf-8", content: text };
  } catch {
    return value;
  }
}

function valueAt(source: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === "object"
          ? (value as Record<string, unknown>)[key]
          : undefined,
      source,
    );
}

// Missing fields stay absent rather than null: the provider did not send null.
function project(item: unknown, fields: string[]): unknown {
  if (!item || typeof item !== "object") return item;
  const kept: Record<string, unknown> = {};
  for (const path of fields) {
    const value = valueAt(item, path);
    if (value !== undefined) kept[path] = value;
  }
  return kept;
}

export function selected(
  payload: unknown,
  select?: { items?: string; fields: string[] },
): unknown {
  if (!select) return payload;
  const { items, fields } = select;
  if (items) {
    if (!payload || typeof payload !== "object") return payload;
    const envelope = payload as Record<string, unknown>;
    const list = envelope[items];
    if (!Array.isArray(list)) return payload;
    return { ...envelope, [items]: list.map((item) => project(item, fields)) };
  }
  if (Array.isArray(payload))
    return payload.map((item) => project(item, fields));
  return project(payload, fields);
}
