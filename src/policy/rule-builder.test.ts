import { describe, expect, it } from "vitest";
import type { PolicyDocument } from "./document";
import {
  DEFAULT_DENY_REASON,
  DEFAULT_RATE_LIMIT,
  appDecision,
  isToolRuleScaffolded,
  removeAppRules,
  removeToolRule,
  scaffoldToolRule,
  setAppDecision,
  setToolDecision,
  setToolDetail,
  sortForPolicy,
  toolsWithoutRule,
} from "./rule-builder";

const GMAIL_TOOLS = [
  "gmail_search",
  "gmail_read",
  "gmail_draft",
  "gmail_send",
  "gmail_list_labels",
];

describe("scaffoldToolRule", () => {
  it("adds exactly one require-approval rule for the tool", () => {
    const document: PolicyDocument = { rules: [] };
    const result = scaffoldToolRule(document, "gmail_send");
    expect(result.rules).toEqual([
      { tool: "gmail_send", decision: "require-approval" },
    ]);
  });

  it("does not duplicate a rule that already exists for the tool", () => {
    const document: PolicyDocument = {
      rules: [{ tool: "gmail_send", decision: "allow" }],
    };
    const result = scaffoldToolRule(document, "gmail_send");
    expect(result.rules).toEqual([{ tool: "gmail_send", decision: "allow" }]);
  });

  it("leaves other rules untouched", () => {
    const document: PolicyDocument = {
      rules: [{ tool: "slack_post_message", decision: "allow" }],
    };
    const result = scaffoldToolRule(document, "gmail_send");
    expect(result.rules).toEqual([
      { tool: "slack_post_message", decision: "allow" },
      { tool: "gmail_send", decision: "require-approval" },
    ]);
  });
});

describe("removeToolRule", () => {
  it("removes the exact-match rule and nothing else", () => {
    const document: PolicyDocument = {
      rules: [
        { tool: "gmail_send", decision: "require-approval" },
        { tool: "gmail_search", decision: "allow" },
      ],
    };
    const result = removeToolRule(document, "gmail_send");
    expect(result.rules).toEqual([{ tool: "gmail_search", decision: "allow" }]);
  });

  it("does not remove a wildcard rule that would also match the tool", () => {
    const document: PolicyDocument = {
      rules: [{ tool: "gmail_*", decision: "allow" }],
    };
    const result = removeToolRule(document, "gmail_send");
    expect(result.rules).toEqual([{ tool: "gmail_*", decision: "allow" }]);
  });
});

describe("setAppDecision", () => {
  it.each(["allow", "require-approval", "deny"] as const)(
    "gives every tool one exact %s rule, never a wildcard",
    (decision) => {
      const result = setAppDecision({ rules: [] }, GMAIL_TOOLS, decision);
      expect(result.rules).toHaveLength(GMAIL_TOOLS.length);
      for (const tool of GMAIL_TOOLS) {
        expect(result.rules.find((rule) => rule.tool === tool)?.decision).toBe(
          decision,
        );
      }
      expect(result.rules.some((rule) => rule.tool.includes("*"))).toBe(false);
    },
  );

  it("replaces the tools' existing rules in place and leaves wildcards and other apps alone", () => {
    const document: PolicyDocument = {
      rules: [
        { tool: "gmail_*", decision: "allow" },
        { tool: "gmail_send", decision: "allow" },
        { tool: "slack_post_message", decision: "allow" },
      ],
    };
    const result = setAppDecision(document, GMAIL_TOOLS, "deny");
    expect(result.rules[0]).toEqual({ tool: "gmail_*", decision: "allow" });
    expect(result.rules[1]).toEqual({
      tool: "gmail_send",
      decision: "deny",
      reason: DEFAULT_DENY_REASON,
    });
    expect(result.rules).toContainEqual({
      tool: "slack_post_message",
      decision: "allow",
    });
    expect(result.rules).toHaveLength(2 + GMAIL_TOOLS.length);
  });

  it("keeps a tool's reason when it already carried the chosen decision", () => {
    const document: PolicyDocument = {
      rules: [{ tool: "gmail_send", decision: "deny", reason: "locked" }],
    };
    const result = setAppDecision(document, GMAIL_TOOLS, "deny");
    expect(result.rules).toContainEqual({
      tool: "gmail_send",
      decision: "deny",
      reason: "locked",
    });
  });
});

describe("removeAppRules", () => {
  it("removes every rule for the app's tools and leaves other apps alone", () => {
    const document: PolicyDocument = {
      rules: [
        ...GMAIL_TOOLS.map((tool) => ({
          tool,
          decision: "require-approval" as const,
        })),
        { tool: "slack_post_message", decision: "allow" },
      ],
    };
    const result = removeAppRules(document, GMAIL_TOOLS);
    expect(result.rules).toEqual([
      { tool: "slack_post_message", decision: "allow" },
    ]);
  });
});

describe("isToolRuleScaffolded", () => {
  it("is true only when an exact-match rule exists, regardless of decision", () => {
    const document: PolicyDocument = {
      rules: [{ tool: "gmail_read", decision: "allow" }],
    };
    expect(isToolRuleScaffolded(document, "gmail_read")).toBe(true);
    expect(isToolRuleScaffolded(document, "gmail_send")).toBe(false);
  });
});

describe("appDecision", () => {
  it("is null with no rules", () => {
    expect(appDecision({ rules: [] }, GMAIL_TOOLS)).toBeNull();
  });

  it("is the decision when every tool carries the same exact rule", () => {
    const document: PolicyDocument = {
      rules: GMAIL_TOOLS.map((tool) => ({ tool, decision: "allow" as const })),
    };
    expect(appDecision(document, GMAIL_TOOLS)).toBe("allow");
  });

  it("is null when decisions differ or a tool has no rule", () => {
    expect(
      appDecision(
        { rules: [{ tool: "gmail_search", decision: "allow" }] },
        GMAIL_TOOLS,
      ),
    ).toBeNull();
    expect(
      appDecision(
        {
          rules: GMAIL_TOOLS.map((tool, index) =>
            index === 0
              ? { tool, decision: "deny" as const, reason: "no" }
              : { tool, decision: "allow" as const },
          ),
        },
        GMAIL_TOOLS,
      ),
    ).toBeNull();
  });

  it("ignores a wildcard that would cover the tools", () => {
    expect(
      appDecision(
        { rules: [{ tool: "gmail_*", decision: "allow" }] },
        GMAIL_TOOLS,
      ),
    ).toBeNull();
  });
});

describe("toolsWithoutRule", () => {
  it("counts the tools that deny-by-default would refuse silently", () => {
    // The case this exists for: the rules were written when the app had four tools, and the
    // app definition has since gained a fifth. Everything looks granted and working until an
    // agent calls that one, and then it is refused with no rule to point at.
    const document: PolicyDocument = {
      rules: GMAIL_TOOLS.slice(0, 4).map((tool) => ({
        tool,
        decision: "allow" as const,
      })),
    };
    expect(toolsWithoutRule(document, GMAIL_TOOLS)).toBe(1);
    expect(toolsWithoutRule({ rules: [] }, GMAIL_TOOLS)).toBe(
      GMAIL_TOOLS.length,
    );
    expect(
      toolsWithoutRule(
        {
          rules: GMAIL_TOOLS.map((tool) => ({
            tool,
            decision: "allow" as const,
          })),
        },
        GMAIL_TOOLS,
      ),
    ).toBe(0);
  });
});

describe("decisions chosen in the builder", () => {
  const alpha: PolicyDocument = {
    rules: [{ tool: "preview_alpha", decision: "require-approval" }],
  };

  it("keeps a rule's place in the document when its decision changes", () => {
    const document: PolicyDocument = {
      rules: [
        { tool: "a_one", decision: "allow" },
        { tool: "a_two", decision: "require-approval" },
        { tool: "a_three", decision: "allow" },
      ],
    };

    // Rewritten in place, not removed and re-appended: the JSON below the
    // builder is read by a person, and rules jumping around as you edit them
    // makes a diff of your own policy unreadable.
    expect(setToolDecision(document, "a_two", "allow").rules).toEqual([
      { tool: "a_one", decision: "allow" },
      { tool: "a_two", decision: "allow" },
      { tool: "a_three", decision: "allow" },
    ]);
  });

  it("supplies the field a deny or a rate-limit cannot be saved without", () => {
    expect(setToolDecision(alpha, "preview_alpha", "deny").rules[0]).toEqual({
      tool: "preview_alpha",
      decision: "deny",
      reason: DEFAULT_DENY_REASON,
    });
    expect(
      setToolDecision(alpha, "preview_alpha", "rate-limit").rules[0],
    ).toEqual({
      tool: "preview_alpha",
      decision: "rate-limit",
      limit: DEFAULT_RATE_LIMIT,
    });
  });

  it("does not overwrite a reason you already wrote", () => {
    const denied = setToolDetail(
      setToolDecision(alpha, "preview_alpha", "deny"),
      "preview_alpha",
      { reason: "Reads production" },
    );

    // Away and back: allow drops the reason (an allow rule may not carry one),
    // but returning to deny while the rule still holds it keeps it.
    const kept = setToolDecision(denied, "preview_alpha", "deny");
    expect(kept.rules[0]).toMatchObject({ reason: "Reads production" });
  });

  it("adds a rule for a tool that has none yet", () => {
    expect(setToolDecision({ rules: [] }, "preview_beta", "allow")).toEqual({
      rules: [{ tool: "preview_beta", decision: "allow" }],
    });
  });
});

describe("sortForPolicy", () => {
  it("puts granted apps first, each group alphabetical", () => {
    const apps = [
      { name: "Slack", granted: false },
      { name: "Gmail", granted: true },
      { name: "Calendar", granted: false },
      { name: "Gitea", granted: true },
    ];
    expect(sortForPolicy(apps).map((app) => app.name)).toEqual([
      "Gitea",
      "Gmail",
      "Calendar",
      "Slack",
    ]);
    expect(apps[0]?.name).toBe("Slack");
  });
});

describe("rules for a connection other than an app's first", () => {
  const OFFICE = ["gmail_office_search", "gmail_office_send"];

  it("name the connection, so they cannot govern the first account", () => {
    const document = setToolDecision(
      { rules: [] },
      "gmail_office_send",
      "deny",
      "gmail_office",
    );
    expect(document.rules).toEqual([
      {
        tool: "gmail_office_send",
        connection: "gmail_office",
        decision: "deny",
        reason: DEFAULT_DENY_REASON,
      },
    ]);
  });

  it("are read, changed and removed only on their own connection", () => {
    const document: PolicyDocument = {
      rules: [
        // The same tool name with no connection is a first-account rule.
        { tool: "gmail_office_search", decision: "allow" },
        {
          tool: "gmail_office_search",
          connection: "gmail_office",
          decision: "require-approval",
        },
      ],
    };
    expect(appDecision(document, OFFICE, "gmail_office")).toBeNull();
    expect(
      setAppDecision(document, OFFICE, "allow", "gmail_office").rules,
    ).toEqual([
      { tool: "gmail_office_search", decision: "allow" },
      {
        tool: "gmail_office_search",
        connection: "gmail_office",
        decision: "allow",
      },
      {
        tool: "gmail_office_send",
        connection: "gmail_office",
        decision: "allow",
      },
    ]);
    expect(removeAppRules(document, OFFICE, "gmail_office").rules).toEqual([
      { tool: "gmail_office_search", decision: "allow" },
    ]);
    expect(toolsWithoutRule(document, OFFICE, "gmail_office")).toBe(1);
  });
});
