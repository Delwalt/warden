import { relations, sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { z } from "zod";

const jsonObjectSchema = z.record(z.string(), z.unknown());
const timestampSchema = z.date();

export const integrationStatuses = ["active", "error", "disconnected"] as const;
export const decisionTypes = [
  "allow",
  "deny",
  "rate-limit",
  "require-approval",
] as const;
export const approvalStatuses = ["pending", "approved", "denied"] as const;
// "expired-subscription" means the push service itself reported the device gone (404/410).
export const deviceRevokeReasons = ["user", "expired-subscription"] as const;
export const deviceKinds = ["phone", "tablet", "laptop", "desktop"] as const;

export const integrations = sqliteTable(
  "integrations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    type: text("type").notNull(),
    encryptedCredentials: text("encrypted_credentials").notNull(),
    status: text("status", { enum: integrationStatuses }).notNull(),
  },
  (table) => [uniqueIndex("integrations_type_unique").on(table.type)],
);

// The slug is in every tool name (`<slug>_<action>`) and keys the credential, so it never changes.
export const connections = sqliteTable(
  "connections",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    slug: text("slug").notNull(),
    appId: text("app_id").notNull(),
    name: text("name").notNull(),
    // Secrets live in the credential, never here.
    config: text("config", { mode: "json" })
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    // accountKey is the provider's stable id: a GitHub login can be renamed, its numeric id cannot.
    account: text("account"),
    accountKey: text("account_key"),
  },
  (table) => [
    uniqueIndex("connections_slug_unique").on(table.slug),
    index("connections_app_id_idx").on(table.appId),
    // Refused in code too; this stops two racing adds both getting through.
    uniqueIndex("connections_app_account_unique")
      .on(table.appId, table.accountKey)
      .where(sql`account_key is not null`),
  ],
);

// Recorded so removing a self-made connection is final rather than undone by the next sync.
export const appSeeds = sqliteTable("app_seeds", {
  appId: text("app_id").primaryKey(),
  seededAt: integer("seeded_at", { mode: "timestamp" }).notNull(),
});

export const agents = sqliteTable("agents", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  apiKeyHash: text("api_key_hash").notNull().unique(),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  // Three characters each side of the key, so a row can be matched to a key nobody stored.
  keyHint: text("key_hint"),
});

// The exposure gate, deliberately separate from `policies` (the execution gate): revoking a
// grant hides an app outright. appId names a definition on disk, not a foreign key.
export const agentAppGrants = sqliteTable(
  "agent_app_grants",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    agentId: integer("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    appId: text("app_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    index("agent_app_grants_agent_id_idx").on(table.agentId),
    uniqueIndex("agent_app_grants_agent_app_unique").on(
      table.agentId,
      table.appId,
    ),
  ],
);

export const policies = sqliteTable(
  "policies",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    agentId: integer("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    toolPattern: text("tool_pattern").notNull(),
    // Null governs each app's first connection only, never an account added later.
    connection: text("connection"),
    decisionType: text("decision_type", { enum: decisionTypes }).notNull(),
    parameters: text("parameters", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
  },
  (table) => [index("policies_agent_id_idx").on(table.agentId)],
);

export const approvals = sqliteTable(
  "approvals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    agentId: integer("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    status: text("status", { enum: approvalStatuses }).notNull(),
    requestDetails: text("request_details", { mode: "json" })
      .$type<Record<string, unknown> | string>()
      .notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    resolvedAt: integer("resolved_at", { mode: "timestamp" }),
    denialReason: text("denial_reason"),
    result: text("result", { mode: "json" }).$type<
      Record<string, unknown> | string
    >(),
    // Set in the same claim that flips pending→approved, so a held call runs at most once.
    consumedAt: integer("consumed_at", { mode: "timestamp" }),
    // Until collected, an identical call from the agent picks this row back up
    // instead of opening a second approval.
    collectedAt: integer("collected_at", { mode: "timestamp" }),
  },
  (table) => [index("approvals_agent_id_idx").on(table.agentId)],
);

export const approverDevices = sqliteTable(
  "approver_devices",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    // Kept, not deleted: the revoke list is the compensating control for a lost phone.
    revoked: integer("revoked", { mode: "boolean" }).notNull().default(false),
    revokedAt: integer("revoked_at", { mode: "timestamp" }),
    revokedReason: text("revoked_reason", { enum: deviceRevokeReasons }),
    // A failure newer than the last acceptance means the device silently can't answer anything.
    lastAcceptedAt: integer("last_accepted_at", { mode: "timestamp" }),
    lastFailureAt: integer("last_failure_at", { mode: "timestamp" }),
    kind: text("kind", { enum: deviceKinds }),
    platform: text("platform"),
    model: text("model"),
  },
  (table) => [
    index("approver_devices_revoked_idx").on(table.revoked),
    // Without it, a browser re-POSTing its subscription on every load would multiply rows.
    uniqueIndex("approver_devices_endpoint_unique").on(table.endpoint),
  ],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    agentId: integer("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    paramsRedacted: text("params_redacted", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    outcome: text("outcome").notNull(),
    policyContext: text("policy_context", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    timestamp: integer("timestamp", { mode: "timestamp" }).notNull(),
  },
  (table) => [index("audit_logs_agent_id_idx").on(table.agentId)],
);

export const rateLimitCounters = sqliteTable(
  "rate_limit_counters",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    agentId: integer("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    date: text("date").notNull(),
    count: integer("count").notNull().default(0),
  },
  (table) => [
    index("rate_limit_counters_agent_id_idx").on(table.agentId),
    uniqueIndex("rate_limit_counters_agent_tool_date_unique").on(
      table.agentId,
      table.tool,
      table.date,
    ),
  ],
);

export const agentsRelations = relations(agents, ({ many }) => ({
  grants: many(agentAppGrants),
  policies: many(policies),
  approvals: many(approvals),
  auditLogs: many(auditLogs),
  rateLimitCounters: many(rateLimitCounters),
}));

export const agentAppGrantsRelations = relations(agentAppGrants, ({ one }) => ({
  agent: one(agents, {
    fields: [agentAppGrants.agentId],
    references: [agents.id],
  }),
}));

export const policiesRelations = relations(policies, ({ one }) => ({
  agent: one(agents, { fields: [policies.agentId], references: [agents.id] }),
}));

export const approvalsRelations = relations(approvals, ({ one }) => ({
  agent: one(agents, { fields: [approvals.agentId], references: [agents.id] }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  agent: one(agents, { fields: [auditLogs.agentId], references: [agents.id] }),
}));

export const rateLimitCountersRelations = relations(
  rateLimitCounters,
  ({ one }) => ({
    agent: one(agents, {
      fields: [rateLimitCounters.agentId],
      references: [agents.id],
    }),
  }),
);

export const integrationRowSchema = z.object({
  id: z.number().int().positive(),
  type: z.string().min(1),
  encryptedCredentials: z.string().min(1),
  status: z.enum(integrationStatuses),
});

export const agentRowSchema = z.object({
  id: z.number().int().positive(),
  apiKeyHash: z.string().min(1),
  name: z.string().min(1),
  createdAt: timestampSchema,
  keyHint: z.string().nullable(),
});

export const agentAppGrantRowSchema = z.object({
  id: z.number().int().positive(),
  agentId: z.number().int().positive(),
  appId: z.string().min(1),
  createdAt: timestampSchema,
});

export const policyRowSchema = z.object({
  id: z.number().int().positive(),
  agentId: z.number().int().positive(),
  toolPattern: z.string().min(1),
  connection: z.string().min(1).nullable(),
  decisionType: z.enum(decisionTypes),
  parameters: jsonObjectSchema,
});

export const approvalRowSchema = z.object({
  id: z.number().int().positive(),
  agentId: z.number().int().positive(),
  status: z.enum(approvalStatuses),
  requestDetails: z.union([jsonObjectSchema, z.string().min(1)]),
  createdAt: timestampSchema,
  resolvedAt: timestampSchema.nullable(),
  denialReason: z.string().nullable(),
  result: z.union([jsonObjectSchema, z.string().min(1)]).nullable(),
  consumedAt: timestampSchema.nullable(),
});

export const approverDeviceRowSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  endpoint: z.string().min(1),
  p256dh: z.string().min(1),
  auth: z.string().min(1),
  createdAt: timestampSchema,
  revoked: z.boolean(),
  revokedAt: timestampSchema.nullable(),
  revokedReason: z.enum(deviceRevokeReasons).nullable(),
  lastAcceptedAt: timestampSchema.nullable(),
  lastFailureAt: timestampSchema.nullable(),
  kind: z.enum(deviceKinds).nullable(),
  platform: z.string().nullable(),
  model: z.string().nullable(),
});

export const auditLogRowSchema = z.object({
  id: z.number().int().positive(),
  agentId: z.number().int().positive(),
  tool: z.string().min(1),
  paramsRedacted: jsonObjectSchema,
  outcome: z.string().min(1),
  policyContext: jsonObjectSchema,
  timestamp: timestampSchema,
});

export const rateLimitCounterRowSchema = z.object({
  id: z.number().int().positive(),
  agentId: z.number().int().positive(),
  tool: z.string().min(1),
  date: z.string().date(),
  count: z.number().int().nonnegative(),
});

export type Integration = typeof integrations.$inferSelect;
export type NewIntegration = typeof integrations.$inferInsert;
export type Agent = typeof agents.$inferSelect;
export type NewAgent = typeof agents.$inferInsert;
export type AgentAppGrant = typeof agentAppGrants.$inferSelect;
export type NewAgentAppGrant = typeof agentAppGrants.$inferInsert;
export type Policy = typeof policies.$inferSelect;
export type NewPolicy = typeof policies.$inferInsert;
export type Approval = typeof approvals.$inferSelect;
export type NewApproval = typeof approvals.$inferInsert;
export type Connection = typeof connections.$inferSelect;
export type ApproverDevice = typeof approverDevices.$inferSelect;
export type NewApproverDevice = typeof approverDevices.$inferInsert;
export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;
export type RateLimitCounter = typeof rateLimitCounters.$inferSelect;
export type NewRateLimitCounter = typeof rateLimitCounters.$inferInsert;
