import { isDashboardRequestAuthenticated } from "@/auth/dashboard";
import { openDatabase } from "@/db/client";
import { revokeDevice } from "@/push/devices";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function unauthorized(): Response {
  return Response.json(
    { error: "Dashboard authentication required." },
    { status: 401 },
  );
}

// POST alongside DELETE because some proxies strip DELETE bodies.
async function revoke(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  if (!isDashboardRequestAuthenticated(request)) return unauthorized();

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id < 1) {
    return Response.json({ error: "Invalid device id." }, { status: 400 });
  }

  const { database, close } = openDatabase();
  try {
    if (!revokeDevice(database, id, "user")) {
      return Response.json(
        { error: "Device not found or already revoked." },
        { status: 404 },
      );
    }
    return new Response(null, { status: 204 });
  } finally {
    close();
  }
}

export async function DELETE(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  return revoke(request, context);
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  return revoke(request, context);
}
