import { describe, expect, it } from "vitest";
import { noticeLine, summarizeCall } from "./summary";

describe("call summary", () => {
  it("reads a repository action as a sentence, not a bag of keys", () => {
    const summary = summarizeCall("gitea_create_pull", {
      owner: "personal",
      repo: "site",
      head: "agent/fix-a-typo",
      title: "Fix a typo",
    });

    expect(summary.app).toBe("gitea");
    expect(summary.action).toBe("Create pull");
    expect(summary.target).toBe("personal/site");
    expect(summary.facts.map((fact) => fact.label)).toEqual([
      "owner",
      "repo",
      "title",
      "head",
    ]);
  });

  it("never returns the bare tool id as its headline", () => {
    // The card shows the tool id separately. An action equal to it would be
    // said twice — and the e2e suite matches the id exactly.
    const summary = summarizeCall("slack_post_message", { channel: "#ops" });
    expect(summary.action).toBe("Post message");
    expect(summary.action).not.toBe("slack_post_message");
    expect(summary.target).toBe("#ops");
  });

  it("names the app a deploy is for, and leads with it", () => {
    const params = {
      changes: "Fix the totals",
      sha: "a".repeat(40),
      app: "billing",
    };
    expect(noticeLine("ci_deploy", params)).toBe("Deploy · billing");
    expect(
      summarizeCall("ci_deploy", params).facts.map((fact) => fact.label),
    ).toEqual(["app", "changes", "sha"]);
  });

  it("degrades to the action alone when nothing names a target", () => {
    const summary = summarizeCall("gitea_list_repos", { limit: 5 });
    expect(summary.target).toBeNull();
    expect(noticeLine("gitea_list_repos", { limit: 5 })).toBe("List repos");
  });

  it("keeps a long argument short enough to sit in a table", () => {
    const summary = summarizeCall("gmail_send", { body: "x".repeat(400) });
    expect(summary.facts[0]!.value).toHaveLength(160);
    expect(summary.facts[0]!.value.endsWith("…")).toBe(true);
  });
});
