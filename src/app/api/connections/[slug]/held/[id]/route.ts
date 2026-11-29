import { dashboardApiUnauthorized } from "@/auth/request";
import { answerHeldSignIn } from "@/connections/oauth";
import {
  connectionErrorResponse,
  withConnections,
} from "@/connections/runtime";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ slug: string; id: string }> },
): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;
  const { slug, id } = await params;
  let replace = false;
  try {
    replace =
      ((await request.json()) as { replace?: unknown }).replace === true;
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }
  try {
    const outcome = await withConnections((context) =>
      answerHeldSignIn(context, slug, id, replace),
    );
    return outcome === "expired"
      ? Response.json(
          {
            error:
              "That sign-in waited too long and was discarded. Reconnect to try again.",
          },
          { status: 410 },
        )
      : Response.json({ outcome });
  } catch (error) {
    return connectionErrorResponse(error);
  }
}
