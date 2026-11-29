import { eq } from "drizzle-orm";
import {
  getApprovalStatus,
  isFinalCollection,
  markApprovalCollected,
} from "@/approvals/repository";
import { findAgentForApiKey } from "@/agents/keys";
import { openDatabase } from "@/db/client";
import { approvals } from "@/db/schema";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function apiKeyFrom(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    return /^Bearer [^\s]+$/iu.test(authorization)
      ? authorization.slice("Bearer ".length)
      : null;
  }
  return null;
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id < 1) {
    return Response.json({ error: "Invalid approval id." }, { status: 400 });
  }

  const apiKey = apiKeyFrom(request);
  if (!apiKey) {
    return Response.json(
      { error: "Authentication is required." },
      { status: 401 },
    );
  }

  const { database, close } = openDatabase();
  try {
    const agent = findAgentForApiKey(database, apiKey);
    if (!agent) {
      return Response.json({ error: "Invalid API key." }, { status: 401 });
    }

    const approval = database
      .select({ agentId: approvals.agentId })
      .from(approvals)
      .where(eq(approvals.id, id))
      .get();

    if (!approval) {
      return Response.json({ error: "Approval not found." }, { status: 404 });
    }

    // Identical to the missing-approval answer, so a key cannot map which ids exist.
    if (approval.agentId !== agent.id) {
      return Response.json({ error: "Approval not found." }, { status: 404 });
    }

    const status = getApprovalStatus(database, id);
    if (!status) {
      return Response.json({ error: "Approval not found." }, { status: 404 });
    }
    if (isFinalCollection(status)) markApprovalCollected(database, id);
    return Response.json(status);
  } finally {
    close();
  }
}
