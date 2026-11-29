import { oauthErrorResponse } from "@/oauth/http";
import { withOAuthFlow } from "@/oauth/runtime";
import { dashboardApiUnauthorized } from "@/auth/request";

export async function GET(
  request: Request,
  context: { params: Promise<{ appId: string }> },
): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;
  try {
    const { appId } = await context.params;
    const authorizationUrl = await withOAuthFlow((flow) => flow.start(appId));
    return Response.redirect(authorizationUrl, 302);
  } catch (error) {
    return oauthErrorResponse(error);
  }
}
