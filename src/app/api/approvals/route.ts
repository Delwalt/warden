import { listApprovals } from "@/approvals/repository";
import { openDatabase } from "@/db/client";
import { dashboardApiUnauthorized } from "@/auth/request";

export function GET(request: Request): Response {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;

  const { database, close } = openDatabase();
  try {
    return Response.json(listApprovals(database));
  } finally {
    close();
  }
}
