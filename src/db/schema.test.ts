import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import {
  agentRowSchema,
  agents,
  approvalRowSchema,
  approverDeviceRowSchema,
  approverDevices,
  approvals,
  auditLogRowSchema,
  auditLogs,
  integrationRowSchema,
  integrations,
  policies,
  policyRowSchema,
  rateLimitCounterRowSchema,
  rateLimitCounters,
  type Agent,
} from "./schema";

describe("database schema", () => {
  it("migrates a fresh database with the ten entity tables", () => {
    const sqlite = new Database(":memory:");

    try {
      migrate(drizzle(sqlite), { migrationsFolder: "./drizzle" });
      const rows = sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle_%' ORDER BY name",
        )
        .all() as Array<{ name: string }>;

      expect(rows.map(({ name }) => name)).toEqual([
        "agent_app_grants",
        "agents",
        "app_seeds",
        "approvals",
        "approver_devices",
        "audit_logs",
        "connections",
        "integrations",
        "policies",
        "rate_limit_counters",
      ]);

      const agentOwnedTables = [
        "approvals",
        "audit_logs",
        "policies",
        "rate_limit_counters",
      ];
      for (const table of agentOwnedTables) {
        const foreignKeys = sqlite.pragma(
          `foreign_key_list(${table})`,
        ) as Array<{
          from: string;
          table: string;
          to: string;
        }>;
        expect(foreignKeys).toContainEqual(
          expect.objectContaining({
            from: "agent_id",
            table: "agents",
            to: "id",
          }),
        );
      }
    } finally {
      sqlite.close();
    }
  });

  it("creates the required columns with their SQLite types and nullability", () => {
    const sqlite = new Database(":memory:");
    const expectedColumns = {
      agents: [
        ["id", "INTEGER", 1, 1],
        ["api_key_hash", "TEXT", 1, 0],
        ["name", "TEXT", 1, 0],
        ["created_at", "INTEGER", 1, 0],
        // Nullable: keys issued before hints were kept have no plaintext left
        // to derive one from, and inventing one would be a lie about which key
        // a row is.
        ["key_hint", "TEXT", 0, 0],
      ],
      approvals: [
        ["id", "INTEGER", 1, 1],
        ["agent_id", "INTEGER", 1, 0],
        ["status", "TEXT", 1, 0],
        ["request_details", "TEXT", 1, 0],
        ["created_at", "INTEGER", 1, 0],
        ["resolved_at", "INTEGER", 0, 0],
        ["denial_reason", "TEXT", 0, 0],
        ["result", "TEXT", 0, 0],
        ["consumed_at", "INTEGER", 0, 0],
        ["collected_at", "INTEGER", 0, 0],
      ],
      approver_devices: [
        ["id", "INTEGER", 1, 1],
        ["name", "TEXT", 1, 0],
        ["endpoint", "TEXT", 1, 0],
        ["p256dh", "TEXT", 1, 0],
        ["auth", "TEXT", 1, 0],
        ["created_at", "INTEGER", 1, 0],
        ["revoked", "INTEGER", 1, 0],
        ["revoked_at", "INTEGER", 0, 0],
        ["revoked_reason", "TEXT", 0, 0],
        ["last_accepted_at", "INTEGER", 0, 0],
        ["last_failure_at", "INTEGER", 0, 0],
        ["kind", "TEXT", 0, 0],
        ["platform", "TEXT", 0, 0],
        ["model", "TEXT", 0, 0],
      ],
      audit_logs: [
        ["id", "INTEGER", 1, 1],
        ["agent_id", "INTEGER", 1, 0],
        ["tool", "TEXT", 1, 0],
        ["params_redacted", "TEXT", 1, 0],
        ["outcome", "TEXT", 1, 0],
        ["policy_context", "TEXT", 1, 0],
        ["timestamp", "INTEGER", 1, 0],
      ],
      integrations: [
        ["id", "INTEGER", 1, 1],
        ["type", "TEXT", 1, 0],
        ["encrypted_credentials", "TEXT", 1, 0],
        ["status", "TEXT", 1, 0],
      ],
      policies: [
        ["id", "INTEGER", 1, 1],
        ["agent_id", "INTEGER", 1, 0],
        ["tool_pattern", "TEXT", 1, 0],
        ["connection", "TEXT", 0, 0],
        ["decision_type", "TEXT", 1, 0],
        ["parameters", "TEXT", 1, 0],
      ],
      rate_limit_counters: [
        ["id", "INTEGER", 1, 1],
        ["agent_id", "INTEGER", 1, 0],
        ["tool", "TEXT", 1, 0],
        ["date", "TEXT", 1, 0],
        ["count", "INTEGER", 1, 0],
      ],
    } as const;

    try {
      migrate(drizzle(sqlite), { migrationsFolder: "./drizzle" });

      for (const [table, expected] of Object.entries(expectedColumns)) {
        const columns = sqlite.pragma(`table_info(${table})`) as Array<{
          name: string;
          type: string;
          notnull: number;
          pk: number;
        }>;
        expect(
          columns.map(({ name, type, notnull, pk }) => [
            name,
            type,
            notnull,
            pk,
          ]),
        ).toEqual(expected);
      }
    } finally {
      sqlite.close();
    }
  });

  it("exports consumable table definitions, inferred types, and row schemas", () => {
    const tableDefinitions = [
      integrations,
      agents,
      policies,
      approvals,
      approverDevices,
      auditLogs,
      rateLimitCounters,
    ];
    const representativeAgent: Agent = {
      id: 1,
      apiKeyHash: "hash",
      name: "Test agent",
      createdAt: new Date(),
      keyHint: "wdn_abc…xyz",
    };

    expect(tableDefinitions).toHaveLength(7);
    expect(agentRowSchema.parse(representativeAgent)).toEqual(
      representativeAgent,
    );
    expect(
      integrationRowSchema.parse({
        id: 1,
        type: "gmail",
        encryptedCredentials: "v1:iv:tag:ciphertext",
        status: "active",
      }),
    ).toBeDefined();
    expect(
      policyRowSchema.parse({
        id: 1,
        agentId: 1,
        toolPattern: "gmail_*",
        connection: null,
        decisionType: "allow",
        parameters: {},
      }),
    ).toBeDefined();
    expect(
      approvalRowSchema.parse({
        id: 1,
        agentId: 1,
        status: "pending",
        requestDetails: {},
        createdAt: new Date(),
        resolvedAt: null,
        denialReason: null,
        result: null,
        consumedAt: null,
      }),
    ).toBeDefined();
    expect(
      auditLogRowSchema.parse({
        id: 1,
        agentId: 1,
        tool: "gmail_search",
        paramsRedacted: {},
        outcome: "allowed",
        policyContext: {},
        timestamp: new Date(),
      }),
    ).toBeDefined();
    expect(
      approverDeviceRowSchema.parse({
        id: 1,
        name: "Alex's iPhone",
        endpoint: "https://push.example/abc",
        p256dh: "p256dh",
        auth: "auth",
        createdAt: new Date(),
        revoked: false,
        revokedAt: null,
        revokedReason: null,
        lastAcceptedAt: null,
        lastFailureAt: null,
        kind: null,
        platform: null,
        model: null,
      }),
    ).toBeDefined();
    expect(
      rateLimitCounterRowSchema.parse({
        id: 1,
        agentId: 1,
        tool: "gmail_search",
        date: "2026-08-30",
        count: 1,
      }),
    ).toBeDefined();

    expect(() =>
      agentRowSchema.parse({ ...representativeAgent, name: 42 }),
    ).toThrow();
    expect(() => policyRowSchema.parse({ id: 1, agentId: 1 })).toThrow();
    expect(() =>
      integrationRowSchema.parse({
        id: 1,
        type: "gmail",
        encryptedCredentials: "ciphertext",
      }),
    ).toThrow();
    expect(() =>
      approvalRowSchema.parse({
        id: 1,
        agentId: 1,
        status: "pending",
        requestDetails: {},
        createdAt: "2026-08-30",
        resolvedAt: null,
        denialReason: null,
      }),
    ).toThrow();
    expect(() =>
      auditLogRowSchema.parse({
        id: 1,
        agentId: 1,
        tool: "gmail_search",
        paramsRedacted: {},
        outcome: "allowed",
        policyContext: {},
      }),
    ).toThrow();
    expect(() =>
      rateLimitCounterRowSchema.parse({
        id: 1,
        agentId: 1,
        tool: "gmail_search",
        date: "not-a-date",
        count: "1",
      }),
    ).toThrow();
  });
});
