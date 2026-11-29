import { listApiKeys } from "@/agents/keys";
import { isDashboardRequestAuthenticated } from "@/auth/dashboard";
import { listGrants, replaceGrants } from "@/grants/repository";
import { grantKeysFor, grantViews } from "@/connections/grants";
import { withConnections } from "@/connections/runtime";

// Replaced as a whole set so a save is atomic: interleaved add/remove calls
// could leave an agent holding something nobody chose.

interface RouteContext {
  params: Promise<{ id: string }>;
}

function unauthorized(): Response {
  return Response.json(
    { error: "Dashboard authentication required." },
    { status: 401 },
  );
}

function agentIdFrom(raw: string): number | null {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  if (!isDashboardRequestAuthenticated(request)) return unauthorized();
  const agentId = agentIdFrom((await context.params).id);
  if (agentId === null) {
    return Response.json({ error: "Invalid agent id." }, { status: 400 });
  }
  return withConnections((connections) => {
    if (!listApiKeys(connections.database).some((key) => key.id === agentId)) {
      return Response.json({ error: "Agent not found." }, { status: 404 });
    }
    const granted = new Set(
      listGrants(connections.database, agentId).map((grant) => grant.appId),
    );
    return Response.json({ connections: grantViews(connections, granted) });
  });
}

/** Accepts `connections` (slugs) or `appIds`; an app id grants that app's first connection. */
export async function PUT(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  if (!isDashboardRequestAuthenticated(request)) return unauthorized();
  const agentId = agentIdFrom((await context.params).id);
  if (agentId === null) {
    return Response.json({ error: "Invalid agent id." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Expected a JSON request body." },
      { status: 400 },
    );
  }

  return withConnections((connections) => {
    const keys = grantKeysFor(connections, body);
    if ("error" in keys)
      return Response.json({ error: keys.error }, { status: 400 });
    if (!listApiKeys(connections.database).some((key) => key.id === agentId)) {
      return Response.json({ error: "Agent not found." }, { status: 404 });
    }
    replaceGrants(connections.database, agentId, keys.slugs);
    return Response.json({ connections: [...keys.slugs].sort() });
  });
}
