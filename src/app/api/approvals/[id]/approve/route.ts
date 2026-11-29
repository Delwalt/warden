import { authorizeResolve } from "@/approvals/authorize";
import { isApprovalExpired } from "@/approvals/expiry";
import {
  claimApprovalForExecution,
  getPendingApproval,
  resolveApproval,
  storeApprovalResult,
} from "@/approvals/repository";
import { log as logAudit } from "@/audit/logger";
import { openDatabase } from "@/db/client";
import { grantedAppIds, isConnectionGranted } from "@/grants/repository";
import { executeTool, loadConnectedRegistry } from "@/mcp/execute-tool";
import { matchPolicyRule } from "@/policy/engine";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id < 1) {
    return Response.json({ error: "Invalid approval id." }, { status: 400 });
  }

  const { database, close } = openDatabase();
  try {
    const auth = authorizeResolve(database, request, id);
    if (!auth.ok) {
      return Response.json({ error: auth.error }, { status: auth.status });
    }

    // Revalidate before the claim: the claim marks the row approved and consumed,
    // so a tap must not resurrect permission withdrawn since the hold.
    const pending = getPendingApproval(database, id);
    if (!pending) {
      const existing = claimApprovalForExecution(database, id);
      return existing.status === "not_found"
        ? Response.json({ error: "Approval not found." }, { status: 404 })
        : Response.json(
            { error: "Approval has already been resolved." },
            { status: 409 },
          );
    }

    const refuse = (reason: string, status: number) => {
      resolveApproval(database, id, { status: "denied", reason });
      return Response.json({ status: "denied", reason }, { status });
    };

    if (isApprovalExpired(pending.createdAt, new Date())) {
      return refuse(
        "This request expired before it was answered, and was not run.",
        410,
      );
    }

    const registry = await loadConnectedRegistry(database);

    // A disconnected tool is left to executeTool: one approval authorises one
    // attempt, failures included.
    let integration: {
      type: string;
      grantAliases?: readonly string[];
      isFirstConnection?: boolean;
    } | null = null;
    try {
      integration = registry.resolveTool(pending.call.tool).integration;
    } catch {
      integration = null;
    }

    if (
      integration &&
      !isConnectionGranted(
        grantedAppIds(database, pending.agentId),
        integration,
      )
    ) {
      return refuse(
        `${integration.type} is no longer granted to this agent, so the request was not run.`,
        409,
      );
    }

    // Read the rule rather than evaluate it: evaluate() spends a rate-limit token.
    const scope = integration
      ? {
          connection: integration.type,
          isFirstConnection: integration.isFirstConnection ?? true,
        }
      : undefined;
    const rule = matchPolicyRule(
      database,
      pending.agentId,
      pending.call.tool,
      scope,
    );
    if (!rule || rule.decisionType === "deny") {
      return refuse(
        `Policy no longer permits ${pending.call.tool}, so the request was not run.`,
        409,
      );
    }

    // Exactly-once rests on the claim alone; the reviewed call comes from it,
    // never the request body.
    const claim = claimApprovalForExecution(database, id);
    if (claim.status === "not_found") {
      return Response.json({ error: "Approval not found." }, { status: 404 });
    }
    if (claim.status === "already_resolved") {
      return Response.json(
        { error: "Approval has already been resolved." },
        { status: 409 },
      );
    }

    const execution = await executeTool(
      database,
      registry,
      claim.call.tool,
      claim.call.arguments,
    );
    storeApprovalResult(database, id, execution.payload);

    logAudit(database, {
      agentId: claim.agentId,
      tool: claim.call.tool,
      params: claim.call.arguments,
      sensitive: sensitiveParametersOf(registry, claim.call.tool),
      outcome: execution.outcome,
      policyContext: {
        ruleMatched: rule.toolPattern,
        resolvedVia: "approval",
        approvalId: id,
      },
      timestamp: new Date(),
    });

    const failure = execution.isError
      ? ((execution.payload.error as { message?: string } | undefined)
          ?.message ?? "The app refused the call.")
      : undefined;
    return Response.json({
      status: "approved",
      ...(failure ? { failure } : {}),
    });
  } finally {
    close();
  }
}

function sensitiveParametersOf(
  registry: {
    resolveTool(name: string): {
      tool: { sensitiveParameters?: readonly string[] };
    };
  },
  tool: string,
): readonly string[] {
  try {
    return registry.resolveTool(tool).tool.sensitiveParameters ?? [];
  } catch {
    return [];
  }
}
