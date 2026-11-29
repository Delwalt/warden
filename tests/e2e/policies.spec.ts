import { expect, test, type Page } from "@playwright/test";

// AC4/AC7: the dashboard policy editor highlights JSON, blocks saving
// syntactically invalid JSON with an actionable (non-stack-trace) error while
// leaving the persisted policy untouched, and persists valid JSON so a reload
// shows the saved document. The seed creates "Development Test Agent" with an
// editable policy.
const dashboardPassword = "warden-preview-only";
const AGENT = "Development Test Agent";

const VALID_POLICY = `{
  "rules": [
    { "tool": "gmail_search", "decision": "deny", "reason": "QA locked" }
  ]
}`;

// connect the fixture before exercising its rules so the combined
// reach-and-grants surface can show both a real visibility state and tools. It carries three
// tools (tests/fixtures/app-catalog/preview-multi-tool.json) specifically so "Apply to
// every tool" can be seen telling "all tools alike" from "some tools differ" —
// a single-tool fixture app can't.
const MULTI_TOOL_APP = "Preview Multi Tool";
const MULTI_TOOL_TOOLS = [
  "preview_multi_alpha",
  "preview_multi_beta",
  "preview_multi_gamma",
];

type Decision = "Allow" | "Ask" | "Cap" | "Refuse";

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Instance password").fill(dashboardPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

async function connectMultiToolApp(page: Page): Promise<void> {
  const response = await page.request.put("/api/apps/preview-multi-tool", {
    data: { key: "qa-multi-tool-key" },
  });
  expect(response.ok()).toBe(true);
}

// One rule set per agent, and the agent is picked from a row of tabs rather
// than a <select>. Each tab is numbered, so it is matched on the name inside.
async function selectAgent(page: Page): Promise<void> {
  await page.getByRole("button", { name: AGENT }).click();
}

// The JSON is folded away behind a toggle: the builder above it is what the
// screen opens on, and the text is what you open when you want the authority
// itself. It is closed again on every load, so this is called once per load.
async function showRuleText(page: Page): Promise<void> {
  await page.getByRole("button", { name: /view as rule text/iu }).click();
  await expect(page.locator("#policy-source")).toBeVisible();
}

/** A tool's row in the builder: the only <li> whose text starts with its name. */
function toolRow(page: Page, tool: string) {
  return page.locator("li").filter({ hasText: new RegExp(`^${tool}`, "u") });
}

/** One of the three "Apply to every tool" chips on an app. */
function appChip(page: Page, decision: Exclude<Decision, "Cap">) {
  return page
    .getByRole("group", { name: `Decision for every ${MULTI_TOOL_APP} tool` })
    .getByRole("button", { name: new RegExp(`^${decision}$`, "iu") });
}

/** One of the four decision chips on a tool's row. */
function chip(page: Page, tool: string, decision: Decision) {
  return toolRow(page, tool).getByRole("button", {
    name: new RegExp(`^${decision}$`, "iu"),
  });
}

async function expectChosen(
  page: Page,
  tool: string,
  decision: Decision,
): Promise<void> {
  await expect(chip(page, tool, decision)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
}

async function openPolicyEditorFor(page: Page, source: string): Promise<void> {
  await page.goto("/dashboard/api-keys");
  await selectAgent(page);
  await page.getByText(MULTI_TOOL_APP, { exact: true }).click();
  await showRuleText(page);
  await page.locator("#policy-source").fill(source);
}

async function policyDocument(
  page: Page,
): Promise<{ rules: { tool: string; decision: string }[] }> {
  const value = await page.locator("#policy-source").inputValue();
  return JSON.parse(value) as { rules: { tool: string; decision: string }[] };
}

test.describe.serial("policy editor", () => {
  test("highlights JSON and blocks an invalid save with an actionable error", async ({
    page,
  }) => {
    await login(page);
    await page.goto("/dashboard/api-keys");

    await selectAgent(page);
    await showRuleText(page);
    const editor = page.locator("#policy-source");

    // Syntax highlighting: object keys are rendered as their own colored tokens.
    await expect(page.locator('[data-token="key"]').first()).toBeAttached();

    // Enter syntactically invalid JSON (trailing comma).
    await editor.fill('{ "rules": [], }');

    const error = page.locator("#policy-error");
    await expect(error).toBeVisible();
    await expect(error).toContainText("Invalid JSON");
    // Actionable single-line message, not a raw stack trace (no source frames).
    await expect(error).not.toContainText(".ts");
    await expect(error).not.toContainText("node_modules");

    // Save is blocked while the JSON is invalid.
    await expect(
      page.getByRole("button", { name: /save policy/i }),
    ).toBeDisabled();
  });

  test("persists valid JSON so a reload shows the saved document", async ({
    page,
  }) => {
    await login(page);
    await page.goto("/dashboard/api-keys");
    await selectAgent(page);
    await showRuleText(page);

    const editor = page.locator("#policy-source");
    await editor.fill(VALID_POLICY);

    const save = page.getByRole("button", { name: /save policy/i });
    await expect(save).toBeEnabled();

    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith("/api/policies"),
    );
    await save.click();
    expect((await saved).ok()).toBe(true);
    await expect(page.getByText(/next call obeys it/iu)).toBeVisible();

    // A fresh load reflects the persisted policy.
    await page.reload();
    await selectAgent(page);
    await showRuleText(page);
    await expect(page.locator("#policy-source")).toHaveValue(
      /"reason": "QA locked"/,
    );
  });

  test("rule builder lists a connected app's real tool names, each with its four decisions", async ({
    page,
  }) => {
    await login(page);
    await connectMultiToolApp(page);
    await page.goto("/dashboard/api-keys");
    await selectAgent(page);
    await page.getByText(MULTI_TOOL_APP, { exact: true }).click();

    const panel = page.getByRole("region", { name: "Rule builder" });
    await expect(panel.getByText(MULTI_TOOL_APP)).toBeVisible();
    for (const tool of MULTI_TOOL_TOOLS) {
      await expect(panel.getByText(tool, { exact: true })).toBeVisible();
      // A tool with no rule still offers all four decisions: the row is where
      // a rule is made, not just where an existing one is shown.
      for (const decision of ["Allow", "Ask", "Cap", "Refuse"] as const) {
        await expect(chip(page, tool, decision)).toBeVisible();
      }
    }
  });

  test("saves app reach from the same accordion that exposes its tool rules", async ({
    page,
  }) => {
    await login(page);
    await connectMultiToolApp(page);
    await page.goto("/dashboard/api-keys");
    await selectAgent(page);

    const reach = page.getByRole("switch", {
      name: `Grant ${MULTI_TOOL_APP} to this agent`,
    });
    await expect(reach).toBeVisible();
    if ((await reach.getAttribute("aria-checked")) !== "true") {
      await reach.click();
    }

    // One Save for grants and rules together: there is no separate
    // visibility button to forget.
    await expect(
      page.getByRole("button", { name: /save app visibility/iu }),
    ).toHaveCount(0);
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith("/api/policies"),
    );
    await page.getByRole("button", { name: /^save policy$/iu }).click();
    const response = await saved;
    expect(response.ok()).toBe(true);
    // Grants name connections now; the fixture's first one is preview_multi.
    expect(response.request().postDataJSON()).toMatchObject({
      connections: expect.arrayContaining(["preview_multi"]),
    });

    await page.reload();
    await selectAgent(page);
    await expect(
      page.getByRole("switch", {
        name: `Grant ${MULTI_TOOL_APP} to this agent`,
      }),
    ).toHaveAttribute("aria-checked", "true");
  });

  test("pressing Ask scaffolds exactly one require-approval rule; pressing it again removes it", async ({
    page,
  }) => {
    await login(page);
    await connectMultiToolApp(page);
    await openPolicyEditorFor(page, '{ "rules": [] }');

    await chip(page, "preview_multi_alpha", "Ask").click();
    await expectChosen(page, "preview_multi_alpha", "Ask");
    expect(await policyDocument(page)).toEqual({
      rules: [{ tool: "preview_multi_alpha", decision: "require-approval" }],
    });

    // The selected chip is the off switch too — there is no separate "no rule".
    await chip(page, "preview_multi_alpha", "Ask").click();
    expect(await policyDocument(page)).toEqual({ rules: [] });
  });

  test("Apply to every tool writes one exact rule per tool, not a wildcard, and leaves other apps' rules alone", async ({
    page,
  }) => {
    await login(page);
    await connectMultiToolApp(page);
    await openPolicyEditorFor(
      page,
      '{ "rules": [{ "tool": "gmail_search", "decision": "allow" }] }',
    );

    for (const [chipLabel, decision] of [
      ["Allow", "allow"],
      ["Ask", "require-approval"],
      ["Refuse", "deny"],
    ] as const) {
      await appChip(page, chipLabel).click();
      await expect(appChip(page, chipLabel)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      const document = await policyDocument(page);
      expect(document.rules).toContainEqual({
        tool: "gmail_search",
        decision: "allow",
      });
      for (const tool of MULTI_TOOL_TOOLS) {
        expect(
          document.rules.find((rule) => rule.tool === tool)?.decision,
        ).toBe(decision);
      }
      expect(document.rules).toHaveLength(4);
      expect(document.rules.some((rule) => rule.tool.includes("*"))).toBe(
        false,
      );
    }

    // Cap stays per tool: one number stamped on every tool would be a guess.
    await expect(
      page
        .getByRole("group", {
          name: `Decision for every ${MULTI_TOOL_APP} tool`,
        })
        .getByRole("button", { name: /^cap$/iu }),
    ).toHaveCount(0);

    // Pressing the selected chip again removes those rules, as on a tool row.
    await appChip(page, "Refuse").click();
    expect(await policyDocument(page)).toEqual({
      rules: [{ tool: "gmail_search", decision: "allow" }],
    });
  });

  test("builder state stays in sync with a hand-edited JSON rule", async ({
    page,
  }) => {
    await login(page);
    await connectMultiToolApp(page);
    await openPolicyEditorFor(page, '{ "rules": [] }');

    // No rule means no chip is pressed, and the row says so in words.
    for (const decision of ["Allow", "Ask", "Cap", "Refuse"] as const) {
      await expect(chip(page, "preview_multi_beta", decision)).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }

    await page.locator("#policy-source").fill(
      JSON.stringify({
        rules: [{ tool: "preview_multi_beta", decision: "allow" }],
      }),
    );
    await expectChosen(page, "preview_multi_beta", "Allow");

    // One tool allowed, two with no rule: the app has no single decision.
    for (const decision of ["Allow", "Ask", "Refuse"] as const) {
      await expect(appChip(page, decision)).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }
  });

  test("an app decision shows as selected only when every tool shares it", async ({
    page,
  }) => {
    await login(page);
    await connectMultiToolApp(page);
    await openPolicyEditorFor(
      page,
      JSON.stringify({
        rules: MULTI_TOOL_TOOLS.map((tool) => ({
          tool,
          decision: "require-approval",
        })),
      }),
    );

    await expect(appChip(page, "Ask")).toHaveAttribute("aria-pressed", "true");

    // Remove one tool's rule directly in the JSON: the app no longer has one
    // decision, so nothing reads as selected.
    await page.locator("#policy-source").fill(
      JSON.stringify({
        rules: MULTI_TOOL_TOOLS.slice(1).map((tool) => ({
          tool,
          decision: "require-approval",
        })),
      }),
    );
    await expect(appChip(page, "Ask")).toHaveAttribute("aria-pressed", "false");
  });

  test("editing a scaffolded rule's decision in the JSON is honored on save", async ({
    page,
  }) => {
    await login(page);
    await connectMultiToolApp(page);
    await openPolicyEditorFor(page, '{ "rules": [] }');

    await chip(page, "preview_multi_gamma", "Ask").click();
    await page.locator("#policy-source").fill(
      JSON.stringify({
        rules: [
          {
            tool: "preview_multi_gamma",
            decision: "deny",
            reason: "QA edited decision",
          },
        ],
      }),
    );

    const save = page.getByRole("button", { name: /save policy/i });
    await expect(save).toBeEnabled();
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith("/api/policies"),
    );
    await save.click();
    expect((await saved).ok()).toBe(true);

    await page.reload();
    await selectAgent(page);
    await showRuleText(page);
    await expect(page.locator("#policy-source")).toHaveValue(
      /"reason": "QA edited decision"/,
    );
  });

  test("choosing a decision in the builder rewrites the rule, in place, with the field that decision needs", async ({
    page,
  }) => {
    await login(page);
    await connectMultiToolApp(page);
    await openPolicyEditorFor(page, '{ "rules": [] }');

    await chip(page, "preview_multi_alpha", "Ask").click();
    await chip(page, "preview_multi_beta", "Ask").click();

    // Refusing needs a reason, and the builder supplies one rather than
    // leaving a document that will not parse while you finish typing.
    await chip(page, "preview_multi_alpha", "Refuse").click();
    await page
      .getByLabel("Refusal reason for preview_multi_alpha")
      .fill("Reads production");

    await chip(page, "preview_multi_beta", "Cap").click();
    await page.getByLabel("Daily limit for preview_multi_beta").fill("5");

    // Rewritten where they were: a rule that jumps to the end of the document
    // every time you change it makes your own policy unreadable.
    expect(await policyDocument(page)).toEqual({
      rules: [
        {
          tool: "preview_multi_alpha",
          decision: "deny",
          reason: "Reads production",
        },
        { tool: "preview_multi_beta", decision: "rate-limit", limit: 5 },
      ],
    });

    // And the rule text stays the single source of truth: a hand-edit is read
    // straight back into the chips.
    await page.locator("#policy-source").fill(
      JSON.stringify({
        rules: [{ tool: "preview_multi_alpha", decision: "allow" }],
      }),
    );
    await expectChosen(page, "preview_multi_alpha", "Allow");
  });

  // Precedence is the one rule of this document a reader cannot infer, so the
  // screen has to state it: the chips write one rule per tool, but a
  // hand-written wildcard is still valid and still wins or loses against them.
  test("shows wildcard help text and precedence rules", async ({ page }) => {
    await login(page);
    await page.goto("/dashboard/api-keys");
    await selectAgent(page);

    const panel = page.getByRole("region", { name: "Rule builder" });
    await panel.getByText(/hand-write a rule/i).click();
    await expect(panel.getByText('"gmail_*"')).toBeVisible();
    await expect(
      panel.getByText(/exact-tool rule overrides any wildcard/i),
    ).toBeVisible();
    await expect(
      panel.getByText(/more specific wildcard.*overrides a broader one/i),
    ).toBeVisible();
  });
});
