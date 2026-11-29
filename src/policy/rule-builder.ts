import type { PolicyDocument, PolicyRuleDocument } from "./document";

// Builder state uses exact tool matches only; precedence with wildcard rules is the engine's job.

/** Undefined for an app's first connection; any other must be named or its rules govern the first. */
export type RuleConnection = string | undefined;

function isRuleFor(
  rule: PolicyRuleDocument,
  tool: string,
  connection: RuleConnection,
): boolean {
  return rule.tool === tool && rule.connection === connection;
}

function hasExactRule(
  document: PolicyDocument,
  tool: string,
  connection?: RuleConnection,
): boolean {
  return document.rules.some((rule) => isRuleFor(rule, tool, connection));
}

export function isToolRuleScaffolded(
  document: PolicyDocument,
  tool: string,
  connection?: RuleConnection,
): boolean {
  return hasExactRule(document, tool, connection);
}

/** Deny-by-default refuses these silently, which reads to an agent like a bug, not a decision. */
export function toolsWithoutRule(
  document: PolicyDocument,
  tools: readonly string[],
  connection?: RuleConnection,
): number {
  return tools.filter((tool) => !hasExactRule(document, tool, connection))
    .length;
}

export function scaffoldToolRule(
  document: PolicyDocument,
  tool: string,
  connection?: RuleConnection,
): PolicyDocument {
  if (hasExactRule(document, tool, connection)) return document;
  return {
    rules: [
      ...document.rules,
      withDecision(tool, "require-approval", null, connection),
    ],
  };
}

export function removeToolRule(
  document: PolicyDocument,
  tool: string,
  connection?: RuleConnection,
): PolicyDocument {
  return {
    rules: document.rules.filter((rule) => !isRuleFor(rule, tool, connection)),
  };
}

export function removeAppRules(
  document: PolicyDocument,
  tools: readonly string[],
  connection?: RuleConnection,
): PolicyDocument {
  const toolSet = new Set(tools);
  return {
    rules: document.rules.filter(
      (rule) => !(toolSet.has(rule.tool) && rule.connection === connection),
    ),
  };
}

/** Placeholder defaults: a rule that saves and can be corrected beats a document that won't parse. */
export type RuleDecision = PolicyRuleDocument["decision"];

export const DEFAULT_DENY_REASON = "Blocked by policy";
export const DEFAULT_RATE_LIMIT = 10;

export function ruleFor(
  document: PolicyDocument,
  tool: string,
  connection?: RuleConnection,
) {
  return (
    document.rules.find((rule) => isRuleFor(rule, tool, connection)) ?? null
  );
}

function withDecision(
  tool: string,
  decision: RuleDecision,
  previous: PolicyRuleDocument | null,
  connection?: RuleConnection,
): PolicyRuleDocument {
  const scope = connection ? { connection } : {};
  if (decision === "deny")
    return {
      tool,
      ...scope,
      decision,
      reason:
        previous?.decision === "deny" ? previous.reason : DEFAULT_DENY_REASON,
    };
  if (decision === "rate-limit")
    return {
      tool,
      ...scope,
      decision,
      limit:
        previous?.decision === "rate-limit"
          ? previous.limit
          : DEFAULT_RATE_LIMIT,
    };
  return { tool, ...scope, decision };
}

export function setToolDecision(
  document: PolicyDocument,
  tool: string,
  decision: RuleDecision,
  connection?: RuleConnection,
): PolicyDocument {
  const existing = ruleFor(document, tool, connection);
  if (!existing)
    return {
      rules: [
        ...document.rules,
        withDecision(tool, decision, null, connection),
      ],
    };
  return {
    rules: document.rules.map((rule) =>
      isRuleFor(rule, tool, connection)
        ? withDecision(tool, decision, rule, connection)
        : rule,
    ),
  };
}

export function setToolDetail(
  document: PolicyDocument,
  tool: string,
  detail: { reason?: string; limit?: number },
  connection?: RuleConnection,
): PolicyDocument {
  return {
    rules: document.rules.map((rule) => {
      if (!isRuleFor(rule, tool, connection)) return rule;
      if (rule.decision === "deny" && detail.reason !== undefined)
        return { ...rule, reason: detail.reason };
      if (rule.decision === "rate-limit" && detail.limit !== undefined)
        return { ...rule, limit: detail.limit };
      return rule;
    }),
  };
}

export function appDecision(
  document: PolicyDocument,
  tools: readonly string[],
  connection?: RuleConnection,
): RuleDecision | null {
  if (tools.length === 0) return null;
  const decisions = new Set(
    tools.map((tool) => ruleFor(document, tool, connection)?.decision ?? null),
  );
  if (decisions.size !== 1) return null;
  const [only] = decisions;
  return only ?? null;
}

/** One exact rule per tool, never a wildcard, so each stays individually editable afterwards. */
export function setAppDecision(
  document: PolicyDocument,
  tools: readonly string[],
  decision: RuleDecision,
  connection?: RuleConnection,
): PolicyDocument {
  return tools.reduce(
    (next, tool) =>
      ruleFor(next, tool, connection)?.decision === decision
        ? next
        : setToolDecision(next, tool, decision, connection),
    document,
  );
}

/** Applied on load, not on toggle: a row jumping away from the pointer is worse than no sort. */
export function sortForPolicy<T extends { granted: boolean; name: string }>(
  apps: readonly T[],
): T[] {
  return [...apps].sort(
    (left, right) =>
      Number(right.granted) - Number(left.granted) ||
      left.name.localeCompare(right.name),
  );
}
