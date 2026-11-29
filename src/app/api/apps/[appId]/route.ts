import {
  CatalogError,
  disconnectCatalogApp,
  saveApiKeyCredential,
  saveOAuthClient,
} from "@/catalog/service";
import { dashboardApiUnauthorized } from "@/auth/request";

function field(body: unknown, name: string): string | undefined {
  if (typeof body !== "object" || body === null || !(name in body))
    return undefined;
  const value = (body as Record<string, unknown>)[name];
  return typeof value === "string" ? value : undefined;
}

function errorResponse(error: unknown): Response {
  if (error instanceof CatalogError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  return Response.json(
    { error: "The app connection could not be updated." },
    { status: 500 },
  );
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ appId: string }> },
): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;
  try {
    const { appId } = await context.params;
    const body: unknown = await request.json();

    // The catalog decides which shape is legal for an app, so a mismatched shape
    // is refused, not stored.
    const clientId = field(body, "clientId");
    const clientSecret = field(body, "clientSecret");
    if (clientId !== undefined || clientSecret !== undefined) {
      if (clientId === undefined || clientSecret === undefined) {
        throw new CatalogError(
          "Both a client ID and a client secret are required.",
          400,
        );
      }
      return Response.json({
        status: await saveOAuthClient(appId, clientId, clientSecret),
      });
    }

    const key = field(body, "key");
    if (key === undefined) {
      throw new CatalogError("An API key is required.", 400);
    }
    return Response.json({ status: await saveApiKeyCredential(appId, key) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ appId: string }> },
): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(_request);
  if (unauthorized) return unauthorized;
  try {
    const { appId } = await context.params;
    await disconnectCatalogApp(appId);
    return new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
