import { z } from "zod";
import type { NewPolicy, Policy } from "../db/schema";

// One document per agent maps to one atomic "replace all rows" save. The discriminated union
// makes a deny without a reason a schema error we can name, not a silently empty column.

const toolPattern = z
  .string()
  .min(1, "a tool pattern is required")
  .max(200, "tool pattern is too long");

// Without one, a rule governs each app's first connection.
const connection = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/u, "must be a connection slug")
  .optional();

const ruleSchema = z.discriminatedUnion("decision", [
  z
    .object({ tool: toolPattern, connection, decision: z.literal("allow") })
    .strict(),
  z
    .object({
      tool: toolPattern,
      connection,
      decision: z.literal("deny"),
      reason: z.string().min(1, "a reason is required"),
    })
    .strict(),
  z
    .object({
      tool: toolPattern,
      connection,
      decision: z.literal("rate-limit"),
      limit: z
        .number()
        .int("limit must be a whole number")
        .positive("limit must be greater than zero"),
    })
    .strict(),
  z
    .object({
      tool: toolPattern,
      connection,
      decision: z.literal("require-approval"),
    })
    .strict(),
]);

const documentSchema = z.object({ rules: z.array(ruleSchema) }).strict();

export type PolicyRuleDocument = z.infer<typeof ruleSchema>;
export type PolicyDocument = z.infer<typeof documentSchema>;

export type PolicyDocumentParse =
  | { ok: true; document: PolicyDocument }
  | { ok: false; error: string };

function describeIssue(issue: z.ZodIssue): string {
  const [head, index, field] = issue.path;
  if (head === "rules" && typeof index === "number") {
    const where = `Rule ${index + 1}`;
    if (issue.code === "unrecognized_keys") {
      return `${where}: unexpected field(s): ${issue.keys.join(", ")}`;
    }
    if (issue.code === "invalid_union") {
      return `${where}: "decision" must be one of allow, deny, rate-limit, require-approval`;
    }
    return field
      ? `${where}: "${String(field)}" — ${issue.message}`
      : `${where}: ${issue.message}`;
  }
  if (head === "rules" && issue.code === "invalid_type") {
    return `"rules" must be an array of policy rules`;
  }
  if (issue.code === "unrecognized_keys") {
    return `Unexpected top-level field(s): ${issue.keys.join(", ")}`;
  }
  return issue.path.length
    ? `${issue.path.join(".")}: ${issue.message}`
    : issue.message;
}

export function parsePolicyDocument(source: string): PolicyDocumentParse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Invalid JSON: ${detail}` };
  }

  const result = documentSchema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, error: describeIssue(result.error.issues[0]!) };
  }
  return { ok: true, document: result.data };
}

export function documentToPolicies(
  agentId: number,
  document: PolicyDocument,
): NewPolicy[] {
  return document.rules.map((rule) => ({
    agentId,
    toolPattern: rule.tool,
    connection: rule.connection ?? null,
    decisionType: rule.decision,
    parameters:
      rule.decision === "deny"
        ? { reason: rule.reason }
        : rule.decision === "rate-limit"
          ? { limit: rule.limit }
          : {},
  }));
}

export function policiesToDocument(rows: readonly Policy[]): PolicyDocument {
  return {
    rules: rows.map((row): PolicyRuleDocument => {
      const scope = row.connection ? { connection: row.connection } : {};
      if (row.decisionType === "deny") {
        const reason = row.parameters?.reason;
        return {
          tool: row.toolPattern,
          ...scope,
          decision: "deny",
          reason:
            typeof reason === "string" && reason ? reason : "Blocked by policy",
        };
      }
      if (row.decisionType === "rate-limit") {
        const limit = row.parameters?.limit;
        return {
          tool: row.toolPattern,
          ...scope,
          decision: "rate-limit",
          limit: typeof limit === "number" ? limit : 1,
        };
      }
      if (row.decisionType === "require-approval") {
        return {
          tool: row.toolPattern,
          ...scope,
          decision: "require-approval",
        };
      }
      return { tool: row.toolPattern, ...scope, decision: "allow" };
    }),
  };
}
