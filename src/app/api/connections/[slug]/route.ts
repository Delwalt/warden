import { dashboardApiUnauthorized } from "@/auth/request";
import {
  connectionErrorResponse,
  connectionView,
  withConnections,
} from "@/connections/runtime";
import {
  removeConnection,
  renameConnection,
  updateSettings,
} from "@/connections/service";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function PATCH(
  request: Request,
  { params }: RouteContext,
): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;
  const { slug } = await params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }
  try {
    return await withConnections((context) => {
      let connection = null;
      if (typeof body.name === "string")
        connection = renameConnection(context, slug, body.name);
      if (typeof body.settings === "object" && body.settings !== null)
        connection = updateSettings(
          context,
          slug,
          body.settings as Record<string, unknown>,
        );
      if (!connection)
        return Response.json({ error: "Nothing to change." }, { status: 400 });
      return Response.json({ connection: connectionView(context, connection) });
    });
  } catch (error) {
    return connectionErrorResponse(error);
  }
}

export async function DELETE(
  request: Request,
  { params }: RouteContext,
): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;
  const { slug } = await params;
  try {
    await withConnections((context) => removeConnection(context, slug));
    return new Response(null, { status: 204 });
  } catch (error) {
    return connectionErrorResponse(error);
  }
}
