import { dashboardApiUnauthorized } from "@/auth/request";
import { findConnection } from "@/connections/repository";
import {
  connectionErrorResponse,
  connectionView,
  withConnections,
} from "@/connections/runtime";
import { ConnectionError, replaceCredential } from "@/connections/service";

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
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
  const token = typeof body.token === "string" ? body.token.trim() : "";
  try {
    return await withConnections(async (context) => {
      const connection = findConnection(context.database, slug);
      const app = connection && context.apps.getApp(connection.appId);
      if (!connection || !app)
        throw new ConnectionError("That connection is gone.", 404);
      const type = app.authentication.type;
      if (type !== "apiKey" && type !== "bearer")
        throw new ConnectionError(
          `${app.metadata.name} does not sign in with a token.`,
          400,
        );
      if (!token) throw new ConnectionError("Paste the token.", 400, "token");
      const outcome = await replaceCredential(
        context,
        slug,
        type === "apiKey" ? { type, key: token } : { type: "token", token },
        { acceptDifferentAccount: body.acceptDifferentAccount === true },
      );
      if (outcome.status === "different-account")
        return Response.json(outcome, { status: 409 });
      return Response.json({
        connection: connectionView(context, outcome.connection),
      });
    });
  } catch (error) {
    return connectionErrorResponse(error);
  }
}
