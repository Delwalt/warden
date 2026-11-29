import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import {
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { z } from "zod";
import { agents, policies } from "../db/schema";
import * as schema from "../db/schema";
import { IntegrationRegistry } from "../integrations/registry";
import type {
  Integration,
  IntegrationResult,
  IntegrationTool,
} from "../integrations/types";
import { createMcpRequestHandler } from "../mcp/server";
import { createPolicyEngine } from "../policy/engine";
import { grantApp, revokeApp } from "./repository";

// Exposure is a grant, not an accident.
//
// Two gates now stand in front of every call, and these tests hold the line
// between them. A grant decides whether an agent can *see* an app at all; a
// policy rule decides whether a visible call may *run*. The security claim
// worth testing is the stronger one: an ungranted app is not merely refused,
// it is never mentioned, and nothing reaches the outside world on its behalf.

const GRANTED_KEY = "warden_test_granted";
const BARE_KEY = "warden_test_bare";

function stubTool(name: string): IntegrationTool {
  const parameters = z.object({}).passthrough();
  const returns = z.object({}).passthrough();
  return {
    name,
    description: `Stub ${name}.`,
    parameters,
    returns,
    inputSchema: z.toJSONSchema(parameters),
    outputSchema: z.toJSONSchema(returns),
  };
}

describe("per-agent app grants", () => {
  let sqlite: Database.Database;
  let database: BetterSQLite3Database<typeof schema>;
  let grantedAgentId: number;
  let bareAgentId: number;
  let executeGitea: Mock<Integration["execute"]>;
  let handler: (request: Request) => Promise<Response>;

  const call = (key: string, tool: string, id = 2) =>
    handler(
      new Request("https://warden.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: tool, arguments: {} },
        }),
      }),
    );

  const listToolNames = async (key: string): Promise<string[]> => {
    const response = await handler(
      new Request("https://warden.test/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
      }),
    );
    const body = await response.json();
    return body.result.tools.map((tool: { name: string }) => tool.name);
  };

  const payloadOf = async (
    response: Response,
  ): Promise<Record<string, unknown>> => {
    const body = await response.json();
    return JSON.parse(body.result.content[0].text) as Record<string, unknown>;
  };

  const seedAgent = (name: string, key: string): number =>
    database
      .insert(agents)
      .values({
        name,
        apiKeyHash: createHash("sha256").update(key).digest("hex"),
        createdAt: new Date(),
      })
      .returning({ id: agents.id })
      .get().id;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });

    grantedAgentId = seedAgent("Granted agent", GRANTED_KEY);
    bareAgentId = seedAgent("Bare agent", BARE_KEY);

    executeGitea = vi.fn(async (): Promise<IntegrationResult> => ({
      ok: true,
      data: { ok: 1 },
    }));
    const gitea: Integration = {
      type: "gitea",
      authType: "token",
      getTools: () => [stubTool("gitea_read_file")],
      execute: executeGitea,
      refreshToken: async (credentials) => ({ ok: true, data: credentials }),
    };
    const mail: Integration = {
      type: "mail",
      authType: "oauth2",
      getTools: () => [stubTool("mail_send")],
      execute: async () => ({ ok: true, data: {} }),
      refreshToken: async (credentials) => ({ ok: true, data: credentials }),
    };
    const registry = new IntegrationRegistry();
    registry.register(gitea);
    registry.register(mail);

    // Only one of the two connected apps is granted, and only to one of the two
    // agents. Everything below is a question about that asymmetry.
    grantApp(database, grantedAgentId, "gitea");
    for (const agentId of [grantedAgentId, bareAgentId])
      database
        .insert(policies)
        .values({
          agentId,
          toolPattern: "*",
          decisionType: "allow",
          parameters: {},
        })
        .run();

    handler = createMcpRequestHandler({
      database,
      registry,
      policyEngine: createPolicyEngine(database),
    });
  });

  afterEach(() => sqlite.close());

  it("lists only granted apps' tools, and lists nothing for an agent with no grants", async () => {
    // A permissive "*" allow rule is in force for both agents, so anything
    // hidden here is hidden by the grant gate alone.
    expect(await listToolNames(GRANTED_KEY)).toEqual([
      "gitea_read_file",
      "warden_wait_for_approval",
    ]);
    expect(await listToolNames(BARE_KEY)).toEqual([]);
  });

  it("refuses an ungranted tool as unknown, and never reaches the integration", async () => {
    const payload = await payloadOf(await call(BARE_KEY, "gitea_read_file"));

    // Indistinguishable from a tool that does not exist: telling an agent
    // "that exists but is not yours" would leak the shape of what it was
    // refused. And nothing ran — the gate sits in front of execution, not
    // after it.
    expect(payload.status).toBe("error");
    expect((payload.error as { code: string }).code).toBe("unknown_tool");
    expect(executeGitea).not.toHaveBeenCalled();
  });

  it("hides an app from an agent that was never granted it even while another agent uses it", async () => {
    expect(await listToolNames(GRANTED_KEY)).toContain("gitea_read_file");

    const allowed = await payloadOf(await call(GRANTED_KEY, "gitea_read_file"));
    expect(allowed.status).toBe("success");
    expect(executeGitea).toHaveBeenCalledTimes(1);

    // The other agent's view is unchanged by its neighbour's success.
    expect(await listToolNames(BARE_KEY)).toEqual([]);
  });

  it("never exposes a connected app that nobody was granted", async () => {
    // `mail` is registered and connected, but granted to no one.
    expect(await listToolNames(GRANTED_KEY)).not.toContain("mail_send");
    expect(await listToolNames(BARE_KEY)).not.toContain("mail_send");
  });

  it("stops exposing an app the moment its grant is revoked, with no restart", async () => {
    expect(await listToolNames(GRANTED_KEY)).toEqual([
      "gitea_read_file",
      "warden_wait_for_approval",
    ]);

    revokeApp(database, grantedAgentId, "gitea");

    expect(await listToolNames(GRANTED_KEY)).toEqual([]);
    const payload = await payloadOf(await call(GRANTED_KEY, "gitea_read_file"));
    expect((payload.error as { code: string }).code).toBe("unknown_tool");
    expect(executeGitea).not.toHaveBeenCalled();
  });

  it("grants idempotently, so a repeated grant cannot be half-revoked", async () => {
    grantApp(database, grantedAgentId, "gitea");
    grantApp(database, grantedAgentId, "gitea");
    revokeApp(database, grantedAgentId, "gitea");

    expect(await listToolNames(GRANTED_KEY)).toEqual([]);
  });

  it("tells the caller why a call was refused, in a sentence it can relay", async () => {
    // Deny by default for a granted app: visible, but no rule permits it.
    database.delete(policies).run();
    const payload = await payloadOf(await call(GRANTED_KEY, "gitea_read_file"));

    expect(payload.status).toBe("denied");
    expect(payload.tool).toBe("gitea_read_file");
    expect(payload.app).toBe("gitea");
    expect(String(payload.message)).toContain("denies by default");
    expect(executeGitea).not.toHaveBeenCalled();
  });
});
