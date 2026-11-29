import { deleteApiKey } from "@/agents/keys";
import { isDashboardRequestAuthenticated } from "@/auth/dashboard";
import { openDatabase } from "@/db/client";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function DELETE(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  if (!isDashboardRequestAuthenticated(request)) {
    return Response.json(
      { error: "Dashboard authentication required." },
      { status: 401 },
    );
  }

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id < 1) {
    return Response.json({ error: "Invalid API key id." }, { status: 400 });
  }

  const { database, close } = openDatabase();
  try {
    if (!deleteApiKey(database, id)) {
      return Response.json({ error: "API key not found." }, { status: 404 });
    }
    return new Response(null, { status: 204 });
  } finally {
    close();
  }
}
