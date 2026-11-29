import { openDatabase } from "@/db/client";
import { and, eq } from "drizzle-orm";
import { type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";
import { policies, rateLimitCounters, type Policy } from "../db/schema";
import * as schema from "../db/schema";

type PolicyDatabase = BetterSQLite3Database<typeof schema>;
type ToolParameters = Record<string, unknown>;

export type PolicyDecision =
  | { status: "allowed"; ruleMatched: string | null }
  | {
      status: "allowed";
      ruleMatched: string;
      remaining: number;
      resetAt: string;
    }
  // Null only for the default denial: nothing matched, so there is no rule to name.
  | { status: "denied"; ruleMatched: string | null; reason: string }
  | {
      status: "rate_limited";
      ruleMatched: string;
      remaining: 0;
      resetAt: string;
    }
  | {
      status: "pending_approval";
      ruleMatched: string;
      agentId: number;
      toolName: string;
      params: ToolParameters;
    };

/** A rule naming no connection governs first connections only, so one account's wildcard never reaches another. */
export interface PolicyScope {
  connection: string;
  isFirstConnection: boolean;
}

export interface PolicyEngine {
  evaluate(
    agentId: number,
    toolName: string,
    params: ToolParameters,
    scope?: PolicyScope,
  ): PolicyDecision;
}

interface PolicyEngineOptions {
  now?: () => Date;
}

const denyParametersSchema = z.object({ reason: z.string().min(1) });
const rateLimitParametersSchema = z.object({
  limit: z.number().int().positive(),
});

function patternMatches(pattern: string, toolName: string): boolean {
  if (!pattern.includes("*")) {
    return pattern === toolName;
  }

  const expression = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${expression}$`).test(toolName);
}

function governs(policy: Policy, scope: PolicyScope | undefined): boolean {
  if (policy.connection) return policy.connection === scope?.connection;
  return scope?.isFirstConnection ?? true;
}

function findPolicy(
  agentPolicies: Policy[],
  toolName: string,
  scope?: PolicyScope,
): Policy | null {
  const matches = agentPolicies.filter(
    (policy) =>
      governs(policy, scope) && patternMatches(policy.toolPattern, toolName),
  );

  matches.sort((left, right) => {
    const leftExact = left.toolPattern === toolName;
    const rightExact = right.toolPattern === toolName;
    if (leftExact !== rightExact) {
      return leftExact ? -1 : 1;
    }

    const specificity =
      right.toolPattern.replaceAll("*", "").length -
      left.toolPattern.replaceAll("*", "").length;
    return specificity || left.id - right.id;
  });

  return matches[0] ?? null;
}

function utcDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function nextUtcMidnight(now: Date): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  ).toISOString();
}

/** `evaluate` consumes a rate-limit token, so the approve route re-checks with this instead. */
export function matchPolicyRule(
  database: PolicyDatabase,
  agentId: number,
  toolName: string,
  scope?: PolicyScope,
): Policy | null {
  return findPolicy(
    database.select().from(policies).where(eq(policies.agentId, agentId)).all(),
    toolName,
    scope,
  );
}

export function createPolicyEngine(
  database: PolicyDatabase,
  options: PolicyEngineOptions = {},
): PolicyEngine {
  const now = options.now ?? (() => new Date());

  return {
    evaluate(
      agentId: number,
      toolName: string,
      params: ToolParameters,
      scope?: PolicyScope,
    ): PolicyDecision {
      return database.transaction((tx) => {
        const policy = findPolicy(
          tx.select().from(policies).where(eq(policies.agentId, agentId)).all(),
          toolName,
          scope,
        );

        // Deny by default. Agents may be clever; they are not yet trusted.
        if (!policy) {
          return {
            status: "denied",
            ruleMatched: null,
            reason: "No policy rule permits this tool.",
          };
        }

        if (policy.decisionType === "allow") {
          return { status: "allowed", ruleMatched: policy.toolPattern };
        }

        if (policy.decisionType === "deny") {
          const parsed = denyParametersSchema.safeParse(policy.parameters);
          return {
            status: "denied",
            ruleMatched: policy.toolPattern,
            reason: parsed.success ? parsed.data.reason : "Blocked by policy",
          };
        }

        if (policy.decisionType === "require-approval") {
          return {
            status: "pending_approval",
            ruleMatched: policy.toolPattern,
            agentId,
            toolName,
            params,
          };
        }

        const { limit } = rateLimitParametersSchema.parse(policy.parameters);
        const evaluatedAt = now();
        const date = utcDate(evaluatedAt);
        const resetAt = nextUtcMidnight(evaluatedAt);
        const counters = tx
          .select()
          .from(rateLimitCounters)
          .where(
            and(
              eq(rateLimitCounters.agentId, agentId),
              eq(rateLimitCounters.tool, toolName),
            ),
          )
          .all();
        const currentCounter = counters.find(
          (counter) => counter.date === date,
        );
        const count = currentCounter?.count ?? 0;

        if (count >= limit) {
          return {
            status: "rate_limited",
            ruleMatched: policy.toolPattern,
            remaining: 0,
            resetAt,
          };
        }

        const nextCount = count + 1;
        if (currentCounter) {
          tx.update(rateLimitCounters)
            .set({ count: nextCount })
            .where(eq(rateLimitCounters.id, currentCounter.id))
            .run();
        } else {
          // Stale rows reset on the spot, so storage and enforcement never argue about whether it's tomorrow yet.
          tx.delete(rateLimitCounters)
            .where(
              and(
                eq(rateLimitCounters.agentId, agentId),
                eq(rateLimitCounters.tool, toolName),
              ),
            )
            .run();
          tx.insert(rateLimitCounters)
            .values({ agentId, tool: toolName, date, count: nextCount })
            .run();
        }

        return {
          status: "allowed",
          ruleMatched: policy.toolPattern,
          remaining: limit - nextCount,
          resetAt,
        };
      });
    },
  };
}

export function evaluate(
  agentId: number,
  toolName: string,
  params: ToolParameters,
): PolicyDecision {
  const { database, close } = openDatabase();

  try {
    return createPolicyEngine(database).evaluate(agentId, toolName, params);
  } finally {
    close();
  }
}
