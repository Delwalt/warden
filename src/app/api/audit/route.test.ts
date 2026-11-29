import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agents, auditLogs } from "../../../db/schema";
import * as schema from "../../../db/schema";
import { createAuditGetHandler } from "../../../audit/http";
import { GET as routeGet } from "./route";

describe("GET /api/audit", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let get: ReturnType<typeof createAuditGetHandler>;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    get = createAuditGetHandler(database);
  });

  afterEach(() => sqlite.close());

  it("does not expose the ledger without a dashboard session", () => {
    expect(routeGet(new Request("http://warden.test/api/audit")).status).toBe(
      401,
    );
  });

  it("combines agent, tool, outcome, and inclusive date filters", async () => {
    const firstAgent = addAgent("First agent", "first");
    const secondAgent = addAgent("Second agent", "second");
    addAudit(firstAgent, "gmail_send", "success", "2026-08-29T12:00:00Z");
    addAudit(firstAgent, "gmail_send", "success", "2026-08-30T12:00:00Z");
    addAudit(firstAgent, "gmail_send", "denied", "2026-08-30T13:00:00Z");
    addAudit(secondAgent, "gmail_send", "success", "2026-08-30T14:00:00Z");
    addAudit(firstAgent, "gmail_search", "success", "2026-08-30T15:00:00Z");

    const response = get(
      new Request(
        `http://warden.test/api/audit?agent=${firstAgent}&tool=gmail_send&outcome=success&from=2026-08-30&to=2026-08-30`,
      ),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.records).toHaveLength(1);
    expect(body.records[0]).toMatchObject({
      agentId: firstAgent,
      agentName: "First agent",
      tool: "gmail_send",
      outcome: "success",
      paramsRedacted: { subject: "Visible", body: "[REDACTED]" },
    });
    expect(JSON.stringify(body)).not.toContain("secret body");

    const individuallyFiltered = await Promise.all(
      [
        `agent=${firstAgent}`,
        "tool=gmail_search",
        "outcome=denied",
        "from=2026-08-29&to=2026-08-29",
      ].map(async (filters) => {
        const filtered = get(
          new Request(`http://warden.test/api/audit?${filters}`),
        );
        return filtered.json();
      }),
    );
    expect(individuallyFiltered[0].records).toHaveLength(4);
    expect(individuallyFiltered[1].records).toHaveLength(1);
    expect(individuallyFiltered[2].records).toHaveLength(1);
    expect(individuallyFiltered[3].records).toHaveLength(1);
  });

  it("paginates a stable filtered order without duplicates", async () => {
    const firstAgent = addAgent("First agent", "first");
    const secondAgent = addAgent("Second agent", "second");
    for (let index = 0; index < 7; index += 1) {
      addAudit(firstAgent, "gmail_search", "success", "2026-08-30T12:00:00Z");
    }
    addAudit(secondAgent, "gmail_search", "success", "2026-08-30T12:00:00Z");

    const pages = await Promise.all(
      [1, 2, 3].map(async (page) => {
        const response = get(
          new Request(
            `http://warden.test/api/audit?agent=${firstAgent}&pageSize=3&page=${page}`,
          ),
        );
        return response.json();
      }),
    );
    const ids = pages.flatMap((page) =>
      page.records.map((record: { id: number }) => record.id),
    );

    expect(pages[0].records).toHaveLength(3);
    expect(pages[2].records).toHaveLength(1);
    expect(new Set(ids).size).toBe(7);
    expect(ids).toEqual([...ids].sort((left, right) => right - left));
    expect(pages[0].pagination).toEqual({
      page: 1,
      pageSize: 3,
      total: 7,
      totalPages: 3,
    });
    const firstPageAgain = await get(
      new Request(
        `http://warden.test/api/audit?agent=${firstAgent}&pageSize=3&page=1`,
      ),
    ).json();
    expect(firstPageAgain.records).toEqual(pages[0].records);
  });

  it("rejects malformed ranges and caps page size", async () => {
    const invalid = get(
      new Request("http://warden.test/api/audit?from=tomorrow"),
    );
    const capped = get(
      new Request("http://warden.test/api/audit?pageSize=1000"),
    );

    expect(invalid.status).toBe(400);
    expect((await capped.json()).pagination.pageSize).toBe(100);
  });

  function addAgent(name: string, hash: string): number {
    return database
      .insert(agents)
      .values({ apiKeyHash: hash, name, createdAt: new Date() })
      .returning({ id: agents.id })
      .get().id;
  }

  function addAudit(
    agentId: number,
    tool: string,
    outcome: string,
    timestamp: string,
  ): void {
    database
      .insert(auditLogs)
      .values({
        agentId,
        tool,
        outcome,
        paramsRedacted: { subject: "Visible", body: "[REDACTED]" },
        policyContext: { ruleMatched: tool },
        timestamp: new Date(timestamp),
      })
      .run();
  }
});
