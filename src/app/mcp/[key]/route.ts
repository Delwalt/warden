import { handleMcpRequest } from "@/mcp/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface Context {
  params: Promise<{ key: string }>;
}

// For clients that can't send a header (looking at you, ChatGPT). Off unless
// the operator opts in: keys in URLs tend to wander into proxy and browser logs.
async function withKeyFromPath(
  request: Request,
  context: Context,
): Promise<Response> {
  if (process.env.WARDEN_KEY_IN_URL !== "true")
    return new Response(null, { status: 404 });
  const headers = new Headers(request.headers);
  headers.set("authorization", `Bearer ${(await context.params).key}`);
  return handleMcpRequest(
    new Request(request.url, {
      method: request.method,
      headers,
      body: request.body,
      // @ts-expect-error Node's fetch requires duplex for a streamed body.
      duplex: "half",
    }),
  );
}

export const GET = withKeyFromPath;
export const POST = withKeyFromPath;
export const DELETE = withKeyFromPath;
