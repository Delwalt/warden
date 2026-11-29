import { openDatabase } from "@/db/client";
import { type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { log as logAudit } from "../audit/logger";
import { findAgentForApiKey } from "../agents/keys";
import {
  isLoginRateLimited,
  recordLoginFailure,
  trustedClient,
} from "../auth/login-limit";
import { approvalExpiresAt, isApprovalExpired } from "../approvals/expiry";
import { grantedAppIds, isConnectionGranted } from "../grants/repository";
import * as schema from "../db/schema";
import {
  createPendingApproval,
  findReusableApproval,
  getAgentApproval,
  getApprovalStatus,
  isFinalCollection,
  markApprovalCollected,
  type ApprovalCollection,
} from "../approvals/repository";
import { IntegrationRegistry } from "../integrations/registry";
import { executeTool, loadConnectedRegistry } from "./execute-tool";
import { createPolicyEngine, type PolicyEngine } from "../policy/engine";
import {
  notifyPendingApproval,
  type PendingApprovalNotice,
} from "../push/notify";

export type McpDatabase = BetterSQLite3Database<typeof schema>;

export interface McpServerDependencies {
  database: McpDatabase;
  registry: IntegrationRegistry;
  policyEngine: PolicyEngine;
  decryptCredentials?: (encrypted: string) => string;
  now?: () => Date;
  notifyPendingApproval?: (
    database: McpDatabase,
    notice: PendingApprovalNotice,
  ) => Promise<void>;
  // Defaults stay under the 60-second request timeout MCP clients commonly apply.
  approvalWait?: { timeoutMs: number; intervalMs: number };
}

export const WAIT_FOR_APPROVAL_TOOL = "warden_wait_for_approval";

const DEFAULT_APPROVAL_WAIT = { timeoutMs: 45_000, intervalMs: 1_000 };

// Without it, MCP-only agents just call the tool again, opening a fresh
// approval and buzzing your phone like a toddler asking "are we there yet".
const waitForApprovalTool = {
  name: WAIT_FOR_APPROVAL_TOOL,
  description:
    "Wait for a human to answer a call Warden is holding for approval. Pass the approvalId from the pending_approval response. Returns the tool's result once it is approved, the reason if it is denied, or pending_approval again if nobody has answered within about 45 seconds — then call this again. Never call the held tool again to check on it.",
  inputSchema: {
    type: "object" as const,
    properties: {
      approvalId: {
        type: "integer",
        description: "The approvalId from the pending_approval response.",
      },
    },
    required: ["approvalId"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

interface PolicyContext extends Record<string, unknown> {
  ruleMatched: string | null;
  limitsRemaining: number | null;
  resetsAt: string | null;
}

function apiKeyFrom(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    return /^Bearer [^\s]+$/iu.test(authorization)
      ? authorization.slice("Bearer ".length)
      : null;
  }

  const apiKey = request.headers.get("x-api-key");
  return apiKey && !/\s/u.test(apiKey) ? apiKey : null;
}

function policyContext(decision: {
  ruleMatched: string | null;
  remaining?: number;
  resetAt?: string;
}): PolicyContext {
  return {
    ruleMatched: decision.ruleMatched,
    limitsRemaining: decision.remaining ?? null,
    resetsAt: decision.resetAt ?? null,
  };
}

/** An agent that only sees "error" cannot tell the user whether to retry, reconnect an app, or give up. */
function describeExecution(
  execution: { payload: Record<string, unknown> },
  toolName: string,
  app: string,
): string {
  const error = execution.payload.error as
    | { code?: string; message?: string }
    | undefined;
  if (!error) return `${toolName} ran successfully on ${app}.`;

  switch (error.code) {
    case "authentication_error":
      return `Warden could not run ${toolName}: its stored credential for ${app} is missing or no longer valid. Reconnect ${app} in the Warden dashboard.`;
    case "invalid_parameters":
      return `Warden rejected the arguments for ${toolName}. Check them against the tool's input schema and try again.`;
    case "tool_execution_error":
      return `${app} refused or failed the ${toolName} request${
        error.message ? `: ${error.message}` : ""
      }. This is an error from ${app} itself, not a Warden policy decision.`;
    case "unknown_tool":
      return `Warden has no tool called ${toolName}. It may belong to an app that is not connected, or not granted to this agent.`;
    default:
      return `Warden could not complete ${toolName}: ${error.message ?? "unspecified failure"}.`;
  }
}

function describeAuditFailure(code: string): string {
  switch (code) {
    case "authentication_error":
      return "The stored app credential is missing or no longer valid.";
    case "invalid_parameters":
      return "The tool arguments did not match the required input.";
    case "refresh_error":
      return "The app credential could not be refreshed.";
    case "tool_execution_error":
      return "The connected app refused or failed the request.";
    case "unknown_tool":
      return "The tool is unknown, disconnected, or hidden from this agent.";
    default:
      return "The tool did not complete successfully.";
  }
}

function toolResponse(payload: Record<string, unknown>, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    isError,
  };
}

function pendingPayload(
  approvalId: number,
  tool: string,
  app: string,
  createdAt: Date,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const expiresAt = approvalExpiresAt(createdAt).toISOString();
  return {
    status: "pending_approval",
    tool,
    app,
    approvalId,
    // The only place a caller learns the call is held rather than failed.
    pollUrl: `/api/approvals/${approvalId}/status`,
    expiresAt,
    message: `Warden is holding ${tool} until a human approves it, and has notified their devices. To wait for the answer, call ${WAIT_FOR_APPROVAL_TOOL} with {"approvalId": ${approvalId}}; it returns the result once approved. Do not call ${tool} again to check on it. The request expires at ${expiresAt} if nobody answers.`,
    ...extra,
  };
}

function collectedResponse(
  approvalId: number,
  collection: ApprovalCollection,
  tool: string,
  app: string,
): { outcome: string; payload: Record<string, unknown>; isError: boolean } {
  if (collection.status === "denied") {
    return {
      outcome: "denied",
      isError: true,
      payload: {
        status: "denied",
        tool,
        app,
        approvalId,
        error: {
          code: "approval_denied",
          ...(collection.reason ? { reason: collection.reason } : {}),
        },
        message: `${tool} was not run: the request was declined${
          collection.reason ? ` (${collection.reason})` : ""
        }.`,
      },
    };
  }
  const result = collection.status === "approved" ? collection.result : null;
  const payload = result ?? {};
  const failed = payload.status !== "success";
  return {
    outcome: failed ? "error" : "success",
    isError: failed,
    payload: {
      ...payload,
      tool,
      app,
      approvalId,
      message: `Approved. ${describeExecution({ payload }, tool, app)}`,
    },
  };
}

function unauthorizedResponse(): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32001, message: "Invalid or missing API key." },
    },
    { status: 401 },
  );
}

export function createMcpRequestHandler(
  dependencies: McpServerDependencies,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const apiKey = apiKeyFrom(request);
    if (!apiKey) return unauthorizedResponse();

    const agent = findAgentForApiKey(dependencies.database, apiKey);
    if (!agent) return unauthorizedResponse();

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      // GET /mcp remains the SDK's SSE channel, so POSTs need not be held open.
      enableJsonResponse: true,
    });
    const server = new Server(
      { name: "warden", version: "0.1.0" },
      { capabilities: { tools: {} } },
    );

    // Read per request so a revoked grant governs the very next call; an
    // ungranted app is never even mentioned.
    const granted = grantedAppIds(dependencies.database, agent.id);
    const isGranted = (integration: {
      type: string;
      grantAliases?: readonly string[];
    }) => isConnectionGranted(granted, integration);
    const now = dependencies.now ?? (() => new Date());

    const waitForApproval = async (toolArguments: Record<string, unknown>) => {
      const { approvalId } = toolArguments;
      const approval =
        typeof approvalId === "number" && Number.isSafeInteger(approvalId)
          ? getAgentApproval(dependencies.database, agent.id, approvalId)
          : null;
      if (typeof approvalId !== "number" || !approval) {
        return toolResponse(
          {
            status: "error",
            tool: WAIT_FOR_APPROVAL_TOOL,
            error: { code: "approval_not_found" },
            message:
              "Warden has no held call with that approvalId for this agent. Pass the approvalId from the pending_approval response.",
          },
          true,
        );
      }

      const { tool } = approval.call;
      const app = approval.app ?? tool.split("_")[0] ?? "warden";
      const { timeoutMs, intervalMs } =
        dependencies.approvalWait ?? DEFAULT_APPROVAL_WAIT;
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const collection = getApprovalStatus(dependencies.database, approvalId);
        if (collection && isFinalCollection(collection)) {
          markApprovalCollected(dependencies.database, approvalId);
          const collected = collectedResponse(
            approvalId,
            collection,
            tool,
            app,
          );
          return toolResponse(collected.payload, collected.isError);
        }
        if (
          collection?.status === "pending" &&
          isApprovalExpired(approval.createdAt, now())
        ) {
          return toolResponse(
            {
              status: "expired",
              tool,
              app,
              approvalId,
              error: { code: "approval_expired" },
              message: `Nobody answered the request to run ${tool} before it expired, so it was not run.`,
            },
            true,
          );
        }
        if (Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
      return toolResponse(
        pendingPayload(approvalId, tool, app, approval.createdAt, {
          message: `Still waiting for a human to answer the request to run ${tool}. Call ${WAIT_FOR_APPROVAL_TOOL} with {"approvalId": ${approvalId}} again to keep waiting. Do not call ${tool} again. The request expires at ${approvalExpiresAt(approval.createdAt).toISOString()}.`,
        }),
      );
    };

    server.setRequestHandler(ListToolsRequestSchema, () => {
      const tools = dependencies.registry
        .listTools()
        .filter(({ integration }) => isGranted(integration))
        .map(({ tool }) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          // No outputSchema: the spec then requires structuredContent, and strict
          // clients reject the empty `{}` schemas, failing the whole tools/list.
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
          ...(tool._meta ? { _meta: tool._meta } : {}),
        }));
      return { tools: tools.length ? [...tools, waitForApprovalTool] : [] };
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      // Not audited: the held call was audited when held and when it ran.
      if (params.name === WAIT_FOR_APPROVAL_TOOL) {
        return waitForApproval(params.arguments ?? {});
      }

      const toolArguments = params.arguments ?? {};
      let auditOutcome = "error";
      let auditSensitive: readonly string[] = [];
      let auditPolicyContext: PolicyContext = {
        ruleMatched: null,
        limitsRemaining: null,
        resetsAt: null,
      };

      const respond = (
        outcome: string,
        payload: Record<string, unknown>,
        isError = false,
      ) => {
        auditOutcome = outcome;
        if (outcome === "error") {
          const failure = payload.error;
          if (failure && typeof failure === "object") {
            const { code } = failure as {
              code?: unknown;
            };
            const errorCode =
              typeof code === "string" ? code : "execution_error";
            auditPolicyContext = {
              ...auditPolicyContext,
              errorCode,
              failureReason: describeAuditFailure(errorCode),
            };
          }
        }
        return toolResponse(payload, isError);
      };

      try {
        let registered;
        try {
          registered = dependencies.registry.resolveTool(params.name);
        } catch {
          return respond(
            "error",
            {
              status: "error",
              tool: params.name,
              error: { code: "unknown_tool", message: "Unknown tool." },
              message: `Warden has no tool called ${params.name}. It may belong to an app that is not connected, or not granted to this agent.`,
            },
            true,
          );
        }

        // Same unknown_tool as a missing tool: "it exists, but isn't yours" is still a spoiler.
        auditSensitive = registered.tool.sensitiveParameters ?? [];
        if (!isGranted(registered.integration)) {
          return respond(
            "error",
            {
              status: "error",
              tool: params.name,
              error: { code: "unknown_tool", message: "Unknown tool." },
              message: `Warden has no tool called ${params.name}. It may belong to an app that is not connected, or not granted to this agent.`,
            },
            true,
          );
        }

        const app = registered.integration.appId ?? registered.integration.type;
        const connection = registered.integration.type;

        // Never another account's rules for the same app.
        const scope = {
          connection,
          isFirstConnection: registered.integration.isFirstConnection ?? true,
        };
        const connectionName = registered.integration.connectionName ?? app;
        const decision = dependencies.policyEngine.evaluate(
          agent.id,
          params.name,
          toolArguments,
          scope,
        );
        const intrinsicallyRequiresApproval =
          registered.tool.approval === "required" &&
          decision.status === "allowed";
        const context = policyContext(decision);
        auditPolicyContext = { ...context, connection };

        if (decision.status === "denied") {
          auditPolicyContext = { ...context, reason: decision.reason };
          return respond(
            "denied",
            {
              status: "denied",
              tool: params.name,
              app,
              error: { code: "policy_denied", reason: decision.reason },
              policy: context,
              message: decision.ruleMatched
                ? `Warden refused ${params.name}: ${decision.reason} (rule "${decision.ruleMatched}").`
                : `Warden refused ${params.name}: ${decision.reason} No rule in this agent's policy covers it, and Warden denies by default.`,
            },
            true,
          );
        }

        if (decision.status === "rate_limited") {
          return respond(
            "rate_limited",
            {
              status: "rate_limited",
              tool: params.name,
              app,
              error: { code: "rate_limited", resetAt: decision.resetAt },
              policy: context,
              message: `Warden refused ${params.name}: this agent has used its daily allowance for that tool. The allowance resets at ${decision.resetAt}.`,
            },
            true,
          );
        }

        if (
          decision.status === "pending_approval" ||
          intrinsicallyRequiresApproval
        ) {
          const createdAt = (dependencies.now ?? (() => new Date()))();

          const existing = findReusableApproval(
            dependencies.database,
            agent.id,
            { tool: params.name, arguments: toolArguments },
            createdAt,
          );
          if (existing) {
            auditPolicyContext = { ...context, approvalId: existing.id };
            const collection = getApprovalStatus(
              dependencies.database,
              existing.id,
            );
            if (collection && isFinalCollection(collection)) {
              markApprovalCollected(dependencies.database, existing.id);
              const collected = collectedResponse(
                existing.id,
                collection,
                params.name,
                app,
              );
              return respond(
                collected.outcome,
                { ...collected.payload, policy: context },
                collected.isError,
              );
            }
            return respond(
              "pending",
              pendingPayload(
                existing.id,
                params.name,
                app,
                existing.createdAt,
                {
                  policy: context,
                },
              ),
            );
          }

          const approval = createPendingApproval(dependencies.database, {
            agentId: agent.id,
            // Recorded now, not re-derived later: the policy may be edited before a human looks.
            requestDetails: {
              tool: params.name,
              arguments: toolArguments,
              app,
              connection,
              connectionName,
              ...(registered.integration.account
                ? { account: registered.integration.account }
                : {}),
              rule: decision.ruleMatched,
            },
            createdAt,
          });
          // Guarded so no push failure turns a created approval into an agent-visible error.
          try {
            await (dependencies.notifyPendingApproval ?? notifyPendingApproval)(
              dependencies.database,
              {
                approvalId: approval.id,
                agent: agent.name,
                tool: params.name,
                app,
                connectionName,
                params: toolArguments,
              },
            );
          } catch (error) {
            console.error(
              `Approval ${approval.id}: push fan-out failed (${String(error)}).`,
            );
          }
          return respond(
            "pending",
            pendingPayload(approval.id, params.name, app, createdAt, {
              policy: context,
            }),
          );
        }

        const execution = await executeTool(
          dependencies.database,
          dependencies.registry,
          params.name,
          toolArguments,
          dependencies.decryptCredentials
            ? { decryptCredentials: dependencies.decryptCredentials }
            : {},
        );
        return respond(
          execution.outcome,
          {
            ...execution.payload,
            tool: params.name,
            app,
            policy: context,
            message: describeExecution(execution, params.name, app),
          },
          execution.isError,
        );
      } finally {
        // Never return a response that falsely claims a complete compliance record.
        logAudit(dependencies.database, {
          agentId: agent.id,
          tool: params.name,
          params: toolArguments,
          sensitive: auditSensitive,
          outcome: auditOutcome,
          policyContext: auditPolicyContext,
          timestamp: (dependencies.now ?? (() => new Date()))(),
        });
      }
    });

    // Stateless MCP transports are single-use.
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    const headers = new Headers(response.headers);

    // Next.js rejects transport-level hop-by-hop headers.
    headers.delete("connection");

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

const MCP_MAX_KEY_FAILURES = 30;

export async function handleMcpRequest(request: Request): Promise<Response> {
  const client = trustedClient(request);
  const limitKey = client ? `mcp:${client}` : null;
  if (limitKey && isLoginRateLimited(limitKey, MCP_MAX_KEY_FAILURES))
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32001, message: "Too many invalid API keys." },
      },
      { status: 429 },
    );

  const { database, close } = openDatabase();
  try {
    const apiKey = apiKeyFrom(request);
    if (!apiKey || !findAgentForApiKey(database, apiKey)) {
      if (limitKey) recordLoginFailure(limitKey);
      return unauthorizedResponse();
    }
    return await createMcpRequestHandler({
      database,
      registry: await loadConnectedRegistry(database),
      policyEngine: createPolicyEngine(database),
    })(request);
  } finally {
    close();
  }
}
