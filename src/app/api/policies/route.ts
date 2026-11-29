import { eq } from "drizzle-orm";
import { listApiKeys } from "@/agents/keys";
import { isDashboardRequestAuthenticated } from "@/auth/dashboard";
import { grantKeysFor } from "@/connections/grants";
import { withConnections } from "@/connections/runtime";
import { openDatabase } from "@/db/client";
import { agents } from "@/db/schema";
import { replaceGrants } from "@/grants/repository";
import { parsePolicyDocument } from "@/policy/document";
import { loadPolicyDocument, replacePolicyDocument } from "@/policy/repository";

function unauthorized(): Response {
  return Response.json(
    { error: "Dashboard authentication required." },
    { status: 401 },
  );
}

export function GET(request: Request): Response {
  if (!isDashboardRequestAuthenticated(request)) return unauthorized();

  const { database, close } = openDatabase();
  try {
    const agentsWithPolicies = listApiKeys(database).map((agent) => ({
      id: agent.id,
      name: agent.name,
      document: loadPolicyDocument(database, agent.id),
    }));
    return Response.json({ agents: agentsWithPolicies });
  } finally {
    close();
  }
}

export async function PUT(request: Request): Promise<Response> {
  if (!isDashboardRequestAuthenticated(request)) return unauthorized();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Expected a JSON request body." },
      { status: 400 },
    );
  }

  const record =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const agentId = record.agentId;
  const source = record.source;
  if (typeof agentId !== "number" || !Number.isInteger(agentId)) {
    return Response.json(
      { error: "An agent id is required." },
      { status: 400 },
    );
  }
  if (typeof source !== "string") {
    return Response.json(
      { error: "Policy JSON must be provided as text." },
      { status: 400 },
    );
  }

  // Re-parse the raw text so a crafted request can never persist a malformed policy.
  const parsed = parsePolicyDocument(source);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  // Optional: absent, grants are left as they are.
  let grantKeys: string[] | undefined;
  if (record.connections !== undefined || record.appIds !== undefined) {
    const keys = await withConnections((context) =>
      grantKeysFor(context, record),
    );
    if ("error" in keys)
      return Response.json({ error: keys.error }, { status: 400 });
    grantKeys = [...keys.slugs];
  }

  const { database, close } = openDatabase();
  try {
    const agent = database
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.id, agentId))
      .get();
    if (!agent) {
      return Response.json({ error: "Agent was not found." }, { status: 404 });
    }

    // One transaction, so an agent is never left with new grants and old rules.
    database.transaction(() => {
      if (grantKeys !== undefined) replaceGrants(database, agentId, grantKeys);
      replacePolicyDocument(database, agentId, parsed.document);
    });
    return Response.json({ document: loadPolicyDocument(database, agentId) });
  } finally {
    close();
  }
}
