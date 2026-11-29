import { authorizeResolve } from "@/approvals/authorize";
import { resolveApproval } from "@/approvals/repository";
import { openDatabase } from "@/db/client";
import { z } from "zod";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const denialSchema = z.object({ reason: z.string().optional() }).strict();

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id < 1) {
    return Response.json({ error: "Invalid approval id." }, { status: 400 });
  }

  const body = await request.text();
  let parsed: z.infer<typeof denialSchema>;
  try {
    parsed = denialSchema.parse(body ? JSON.parse(body) : {});
  } catch {
    return Response.json(
      { error: "Body must be JSON shaped as { reason?: string }." },
      { status: 400 },
    );
  }
  const reason = parsed.reason?.trim() || undefined;

  const { database, close } = openDatabase();
  try {
    const auth = authorizeResolve(database, request, id);
    if (!auth.ok) {
      return Response.json({ error: auth.error }, { status: auth.status });
    }

    const result = resolveApproval(database, id, {
      status: "denied",
      ...(reason ? { reason } : {}),
    });
    if (result === "not_found") {
      return Response.json({ error: "Approval not found." }, { status: 404 });
    }
    if (result === "already_resolved") {
      return Response.json(
        { error: "Approval has already been resolved." },
        { status: 409 },
      );
    }
    return Response.json({ status: "denied", ...(reason ? { reason } : {}) });
  } finally {
    close();
  }
}
