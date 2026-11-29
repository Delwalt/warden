import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { agentAppGrants, agents, approvals, policies } from "../src/db/schema";
import { databasePath } from "../src/db/path";

export const DEVELOPMENT_API_KEY = "warden_dev_test_key";

function hashApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

export function seed(databaseUrl = databasePath()): void {
  const sqlite = new Database(databaseUrl);
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite);

  try {
    db.transaction((tx) => {
      const [agent] = tx
        .insert(agents)
        .values({
          apiKeyHash: hashApiKey(DEVELOPMENT_API_KEY),
          name: "Development Test Agent",
          createdAt: new Date(),
        })
        .onConflictDoUpdate({
          target: agents.apiKeyHash,
          set: { name: "Development Test Agent" },
        })
        .returning({ id: agents.id })
        .all();

      if (!agent) {
        throw new Error("Failed to create development test agent");
      }

      // Preview setup may run repeatedly, so each run resets to the same actionable queue.
      tx.delete(policies).where(eq(policies.agentId, agent.id)).run();
      tx.delete(approvals).where(eq(approvals.agentId, agent.id)).run();
      tx.delete(agentAppGrants)
        .where(eq(agentAppGrants.agentId, agent.id))
        .run();

      // Without a grant the seeded agent would discover no tools and the preview would look broken.
      tx.insert(agentAppGrants)
        .values(
          ["gmail", "google-calendar", "slack"].map((appId) => ({
            agentId: agent.id,
            appId,
            createdAt: new Date(),
          })),
        )
        .run();

      tx.insert(policies)
        .values([
          {
            agentId: agent.id,
            toolPattern: "gmail_search",
            decisionType: "allow",
            parameters: {},
          },
          {
            agentId: agent.id,
            toolPattern: "gmail_send",
            decisionType: "require-approval",
            parameters: {},
          },
        ])
        .run();

      // Recent, because the approve route refuses anything past the expiry window.
      const minutesAgo = (minutes: number) =>
        new Date(Math.floor(Date.now() / 1000) * 1000 - minutes * 60_000);

      tx.insert(approvals)
        .values([
          {
            agentId: agent.id,
            status: "pending",
            requestDetails: {
              tool: "gmail_send",
              arguments: {
                to: "finance@example.com",
                subject: "Quarterly results",
                body: "Sensitive quarterly numbers",
              },
              app: "gmail",
              rule: "gmail_send",
            },
            createdAt: minutesAgo(13),
          },
          {
            agentId: agent.id,
            status: "pending",
            requestDetails: {
              tool: "gmail_search",
              arguments: { query: "from:legal newer_than:30d" },
              app: "gmail",
              rule: "gmail_*",
            },
            createdAt: minutesAgo(12),
          },
          {
            agentId: agent.id,
            status: "pending",
            requestDetails: {
              tool: "gmail_send",
              arguments: {
                to: "ops@example.com",
                subject: "Incident follow-up",
                body: "Internal incident details",
              },
            },
            createdAt: minutesAgo(11),
          },
          {
            agentId: agent.id,
            status: "pending",
            requestDetails: {
              tool: "gmail_search",
              arguments: { query: "label:confidential has:attachment" },
            },
            createdAt: minutesAgo(10),
          },
        ])
        .run();
    });
  } finally {
    sqlite.close();
  }

  process.stdout.write(`Development API key: ${DEVELOPMENT_API_KEY}\n`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  seed();
}
