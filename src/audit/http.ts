import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type * as schema from "../db/schema";
import { queryAuditLogs, type AuditQuery } from "./query";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

function positiveInteger(
  value: string | null,
  fallback: number,
): number | null {
  if (value === null) return fallback;
  if (!/^\d+$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function dateBoundary(value: string | null, endOfDay: boolean): Date | null {
  if (value === null) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/u.test(value)
    ? `${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`
    : value;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function parseAuditQuery(
  searchParams: URLSearchParams,
): AuditQuery | null {
  const page = positiveInteger(searchParams.get("page"), 1);
  const requestedPageSize = positiveInteger(
    searchParams.get("pageSize"),
    DEFAULT_PAGE_SIZE,
  );
  const fromValue = searchParams.get("from");
  const toValue = searchParams.get("to");
  const from = dateBoundary(fromValue, false);
  const to = dateBoundary(toValue, true);
  if (
    page === null ||
    requestedPageSize === null ||
    (fromValue !== null && from === null) ||
    (toValue !== null && to === null) ||
    (from && to && from > to)
  ) {
    return null;
  }

  return {
    agent: searchParams.get("agent") || undefined,
    tool: searchParams.get("tool") || undefined,
    outcome: searchParams.get("outcome") || undefined,
    from: from ?? undefined,
    to: to ?? undefined,
    page,
    pageSize: Math.min(requestedPageSize, MAX_PAGE_SIZE),
  };
}

export function createAuditGetHandler(
  database: BetterSQLite3Database<typeof schema>,
): (request: Request) => Response {
  return (request: Request): Response => {
    const query = parseAuditQuery(new URL(request.url).searchParams);
    if (!query) {
      return Response.json(
        { error: { code: "invalid_query", message: "Invalid audit filters." } },
        { status: 400 },
      );
    }

    return Response.json(queryAuditLogs(database, query));
  };
}
