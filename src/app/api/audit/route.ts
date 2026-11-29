import { openDatabase } from "@/db/client";
import { createAuditGetHandler } from "../../../audit/http";
import { dashboardApiUnauthorized } from "@/auth/request";

export function GET(request: Request): Response {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;

  const { database, close } = openDatabase();

  try {
    return createAuditGetHandler(database)(request);
  } finally {
    close();
  }
}
