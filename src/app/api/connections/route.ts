import { dashboardApiUnauthorized } from "@/auth/request";
import {
  backfillAccounts,
  connectionErrorResponse,
  connectionView,
  listViews,
  withConnections,
} from "@/connections/runtime";
import {
  checkNewConnection,
  ConnectionError,
  createConnection,
} from "@/connections/service";
import type { CredentialSet } from "@/credentials/service";
import { oauthErrorResponse } from "@/oauth/http";
import { stateStore } from "@/oauth/runtime";
import { OAuthFlow } from "@/oauth/service";

export async function GET(request: Request): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;
  try {
    return Response.json(
      await withConnections(async (context) => {
        await backfillAccounts(context);
        return listViews(context);
      }),
    );
  } catch (error) {
    return connectionErrorResponse(error);
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// OAuth connections are made by the callback: an abandoned sign-in leaves nothing.
export async function POST(request: Request): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }
  const input = {
    appId: text(body.appId),
    name: text(body.name),
    slug: text(body.slug),
    settings:
      typeof body.settings === "object" && body.settings !== null
        ? (body.settings as Record<string, unknown>)
        : {},
  };
  try {
    return await withConnections(async (context) => {
      const { app, name, slug, config } = checkNewConnection(context, input);
      if (app.authentication.type === "oauth2") {
        const flow = new OAuthFlow({
          registry: context.apps,
          credentials: context.credentials!,
          stateStore,
        });
        const authorizeUrl = flow.start(app.id, slug, {
          kind: "create",
          name,
          settings: config,
        });
        return Response.json({ authorizeUrl: authorizeUrl.toString() });
      }
      let credential: CredentialSet | null = null;
      if (app.authentication.type !== "none") {
        const token = text(body.token).trim();
        if (!token)
          throw new ConnectionError(
            `Paste the ${app.metadata.name} token.`,
            400,
            "token",
          );
        credential =
          app.authentication.type === "apiKey"
            ? { type: "apiKey", key: token }
            : { type: "token", token };
      }
      const created = await createConnection(context, input, credential);
      return Response.json(
        { connection: connectionView(context, created) },
        { status: 201 },
      );
    });
  } catch (error) {
    if (error instanceof ConnectionError) return connectionErrorResponse(error);
    return oauthErrorResponse(error);
  }
}
