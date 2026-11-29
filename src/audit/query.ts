import { and, asc, count, desc, eq, gte, lte, or, type SQL } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { agents, auditLogs } from "../db/schema";
import type * as schema from "../db/schema";

type AuditDatabase = BetterSQLite3Database<typeof schema>;

export interface AuditQuery {
  agent?: string;
  tool?: string;
  outcome?: string;
  from?: Date;
  to?: Date;
  page: number;
  pageSize: number;
}

export interface AuditRecord {
  id: number;
  agentId: number;
  agentName: string;
  tool: string;
  paramsRedacted: Record<string, unknown>;
  outcome: string;
  policyContext: Record<string, unknown>;
  timestamp: Date;
}

export interface AuditPage {
  records: AuditRecord[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

function conditionsFor(query: AuditQuery): SQL[] {
  const conditions: SQL[] = [];
  if (query.agent) {
    const agentId = Number(query.agent);
    const agentCondition =
      Number.isInteger(agentId) && agentId > 0
        ? or(eq(agents.id, agentId), eq(agents.name, query.agent))
        : eq(agents.name, query.agent);
    if (agentCondition) conditions.push(agentCondition);
  }
  if (query.tool) conditions.push(eq(auditLogs.tool, query.tool));
  if (query.outcome) conditions.push(eq(auditLogs.outcome, query.outcome));
  if (query.from) conditions.push(gte(auditLogs.timestamp, query.from));
  if (query.to) conditions.push(lte(auditLogs.timestamp, query.to));
  return conditions;
}

export function queryAuditLogs(
  database: AuditDatabase,
  query: AuditQuery,
): AuditPage {
  const where = and(...conditionsFor(query));
  const total =
    database
      .select({ value: count() })
      .from(auditLogs)
      .innerJoin(agents, eq(auditLogs.agentId, agents.id))
      .where(where)
      .get()?.value ?? 0;
  const records = database
    .select({
      id: auditLogs.id,
      agentId: auditLogs.agentId,
      agentName: agents.name,
      tool: auditLogs.tool,
      paramsRedacted: auditLogs.paramsRedacted,
      outcome: auditLogs.outcome,
      policyContext: auditLogs.policyContext,
      timestamp: auditLogs.timestamp,
    })
    .from(auditLogs)
    .innerJoin(agents, eq(auditLogs.agentId, agents.id))
    .where(where)
    .orderBy(desc(auditLogs.timestamp), desc(auditLogs.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize)
    .all();

  return {
    records,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.ceil(total / query.pageSize),
    },
  };
}

export function listAuditAgents(
  database: AuditDatabase,
): Array<{ id: number; name: string }> {
  return database
    .selectDistinct({ id: agents.id, name: agents.name })
    .from(agents)
    .innerJoin(auditLogs, eq(agents.id, auditLogs.agentId))
    .orderBy(asc(agents.name), asc(agents.id))
    .all();
}
