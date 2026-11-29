import { completeSignIn } from "@/connections/oauth";
import { withConnections } from "@/connections/runtime";
import { ConnectionError } from "@/connections/service";
import { stateStore } from "@/oauth/runtime";
import { OAuthFlow, OAuthFlowError } from "@/oauth/service";

function back(query: Record<string, string>): Response {
  return new Response(null, {
    status: 302,
    headers: {
      location: `/dashboard/apps?${new URLSearchParams(query).toString()}`,
    },
  });
}

export async function GET(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  try {
    const outcome = await withConnections(async (context) => {
      const { target, credentials } = await new OAuthFlow({
        registry: context.apps,
        credentials: context.credentials!,
        stateStore,
      }).exchange({
        state: query.get("state") ?? undefined,
        code: query.get("code") ?? undefined,
        error: query.get("error") ?? undefined,
      });
      return completeSignIn(context, target, credentials);
    });
    if (outcome.kind === "connected")
      return back({ connection: outcome.slug, signedIn: "1" });
    return back({
      connection: outcome.slug,
      held: outcome.pendingId,
      account: outcome.account,
      ...(outcome.previous ? { previous: outcome.previous } : {}),
    });
  } catch (error) {
    const message =
      error instanceof ConnectionError || error instanceof OAuthFlowError
        ? error.message
        : "The sign-in could not be completed. Nothing was changed.";
    return back({ error: message });
  }
}
