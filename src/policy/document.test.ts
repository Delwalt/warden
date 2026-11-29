import { describe, expect, it } from "vitest";
import type { Policy } from "../db/schema";
import {
  documentToPolicies,
  parsePolicyDocument,
  policiesToDocument,
} from "./document";

describe("parsePolicyDocument", () => {
  it("accepts a well-formed rule set", () => {
    const result = parsePolicyDocument(
      JSON.stringify({
        rules: [
          { tool: "gmail_send", decision: "deny", reason: "no sending" },
          { tool: "gmail_*", decision: "rate-limit", limit: 10 },
          { tool: "gmail_search", decision: "allow" },
          { tool: "gmail_draft", decision: "require-approval" },
        ],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("reports invalid JSON without a stack trace", () => {
    // Trailing comma — a classic hand-edit mistake.
    const result = parsePolicyDocument('{ "rules": [], }');
    expect(result).toEqual({
      ok: false,
      error: expect.stringContaining("Invalid JSON"),
    });
  });

  it("names the rule and field missing for a deny", () => {
    const result = parsePolicyDocument(
      JSON.stringify({ rules: [{ tool: "gmail_send", decision: "deny" }] }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("Rule 1");
      expect(result.error).toContain("reason");
    }
  });

  it("rejects an unknown decision with the allowed set", () => {
    const result = parsePolicyDocument(
      JSON.stringify({ rules: [{ tool: "gmail_send", decision: "nope" }] }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("Rule 1");
      expect(result.error).toContain("rate-limit");
    }
  });

  it("rejects a non-positive rate limit", () => {
    const result = parsePolicyDocument(
      JSON.stringify({
        rules: [{ tool: "gmail_send", decision: "rate-limit", limit: 0 }],
      }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects unexpected fields on a rule", () => {
    const result = parsePolicyDocument(
      JSON.stringify({
        rules: [{ tool: "gmail_send", decision: "allow", limit: 3 }],
      }),
    );
    expect(result.ok).toBe(false);
  });
});

describe("document <-> policy row conversion", () => {
  it("maps each decision to its stored parameters", () => {
    const parsed = parsePolicyDocument(
      JSON.stringify({
        rules: [
          { tool: "a", decision: "deny", reason: "why" },
          { tool: "b", decision: "rate-limit", limit: 5 },
          { tool: "c", decision: "allow" },
          { tool: "d", decision: "require-approval" },
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(documentToPolicies(7, parsed.document)).toEqual([
      {
        agentId: 7,
        toolPattern: "a",
        connection: null,
        decisionType: "deny",
        parameters: { reason: "why" },
      },
      {
        agentId: 7,
        toolPattern: "b",
        connection: null,
        decisionType: "rate-limit",
        parameters: { limit: 5 },
      },
      {
        agentId: 7,
        toolPattern: "c",
        connection: null,
        decisionType: "allow",
        parameters: {},
      },
      {
        agentId: 7,
        toolPattern: "d",
        connection: null,
        decisionType: "require-approval",
        parameters: {},
      },
    ]);
  });

  it("round-trips stored rows back into an editable document", () => {
    const rows: Policy[] = [
      {
        id: 1,
        agentId: 7,
        toolPattern: "a",
        connection: null,
        decisionType: "deny",
        parameters: { reason: "why" },
      },
      {
        id: 2,
        agentId: 7,
        toolPattern: "b",
        connection: null,
        decisionType: "rate-limit",
        parameters: { limit: 5 },
      },
      {
        id: 3,
        agentId: 7,
        toolPattern: "c",
        connection: null,
        decisionType: "allow",
        parameters: {},
      },
    ];
    expect(policiesToDocument(rows)).toEqual({
      rules: [
        { tool: "a", decision: "deny", reason: "why" },
        { tool: "b", decision: "rate-limit", limit: 5 },
        { tool: "c", decision: "allow" },
      ],
    });
  });
});
