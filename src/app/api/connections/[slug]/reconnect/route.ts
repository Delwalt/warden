import { dashboardApiUnauthorized } from "@/auth/request";
import { findConnection } from "@/connections/repository";
import { withConnections } from "@/connections/runtime";
import { oauthErrorResponse } from "@/oauth/http";
import { stateStore } from "@/oauth/runtime";
import { OAuthFlow } from "@/oauth/service";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;
  const { slug } = await params;
  try {
    const url = await withConnections((context) => {
      const connection = findConnection(context.database, slug);
      if (!connection)
        return Response.json(
          { error: "That connection is gone." },
          { status: 404 },
        );
      return new OAuthFlow({
        registry: context.apps,
        credentials: context.credentials!,
        stateStore,
      }).start(connection.appId, slug, { kind: "reconnect" });
    });
    return url instanceof Response ? url : Response.redirect(url, 302);
  } catch (error) {
    return oauthErrorResponse(error);
  }
}
