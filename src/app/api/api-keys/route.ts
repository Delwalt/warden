import { createApiKey, listApiKeys } from "@/agents/keys";
import { isDashboardRequestAuthenticated } from "@/auth/dashboard";
import { openDatabase } from "@/db/client";

function unauthorized(): Response {
  return Response.json(
    { error: "Dashboard authentication required." },
    { status: 401 },
  );
}

export function GET(request: Request): Response {
  if (!isDashboardRequestAuthenticated(request)) return unauthorized();

  const { database, close } = openDatabase();
  try {
    return Response.json({ keys: listApiKeys(database) });
  } finally {
    close();
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!isDashboardRequestAuthenticated(request)) return unauthorized();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Expected a JSON request body." },
      { status: 400 },
    );
  }
  const name =
    typeof body === "object" && body !== null && "name" in body
      ? body.name
      : undefined;
  if (
    typeof name !== "string" ||
    name.trim().length === 0 ||
    name.length > 100
  ) {
    return Response.json(
      { error: "Key name must be between 1 and 100 characters." },
      { status: 400 },
    );
  }

  const { database, close } = openDatabase();
  try {
    const key = createApiKey(database, name.trim());
    return Response.json({ key }, { status: 201 });
  } finally {
    close();
  }
}
