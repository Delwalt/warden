import { expect, test } from "@playwright/test";

const dashboardPassword = "warden-preview-only";

async function signIn(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Instance password").fill(dashboardPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard\/approvals$/);
  await page.goto("/dashboard/api-keys");
}

test("client config is discoverable beside the selected agent key", async ({
  page,
}) => {
  await signIn(page);

  const panel = page.getByRole("region", { name: "Client configuration" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Copy client config")).toBeVisible();
});

test("dashboard panel snippet only ever contains the placeholder key", async ({
  page,
}) => {
  await signIn(page);

  const panel = page.getByRole("region", { name: "Client configuration" });
  await panel.getByText("Copy client config").click();
  const directSnippet = await panel.locator("pre").textContent();
  expect(directSnippet).toContain("<YOUR_WARDEN_KEY>");

  await panel.getByRole("tab", { name: "mcp-remote bridge" }).click();
  const bridgeSnippet = await panel.locator("pre").textContent();
  expect(bridgeSnippet).toContain("<YOUR_WARDEN_KEY>");
  expect(bridgeSnippet).not.toEqual(directSnippet);

  const panelText = await panel.textContent();
  expect(panelText).not.toMatch(/wdn_[A-Za-z0-9_-]{20,}/);
  expect(panelText).not.toMatch(/[a-f0-9]{64}/);
});

test("dashboard panel copy control copies the placeholder snippet", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);

  const panel = page.getByRole("region", { name: "Client configuration" });
  await panel.getByText("Copy client config").click();
  const onScreenSnippet = await panel.locator("pre").textContent();
  await panel.getByRole("button", { name: "Copy snippet" }).click();
  await expect(panel.getByRole("button", { name: "Copied" })).toBeVisible();

  const clipboardText = await page.evaluate(() =>
    navigator.clipboard.readText(),
  );
  expect(clipboardText).toBe(onScreenSnippet);
  expect(clipboardText).toContain("<YOUR_WARDEN_KEY>");
});

test("creating a key reveals a real, two-format snippet once and never again after navigating away", async ({
  page,
}) => {
  await signIn(page);

  const name = `Connect agent QA key ${Date.now()}`;
  await page.goto("/dashboard/api-keys");
  // Issuing is a focused modal: the screen stays about existing agents until
  // the operator explicitly asks to create another identity.
  await page.getByRole("button", { name: "+ New agent" }).click();
  await page.getByLabel("Agent name").fill(name);
  await page.getByRole("button", { name: "Issue key" }).click();

  const reveal = page
    .locator("section")
    .filter({ hasText: "Copy this key now" });
  const plaintext = await reveal.locator("code").textContent();
  expect(plaintext).toMatch(/^wdn_[A-Za-z0-9_-]{43}$/);
  expect(plaintext).not.toBeNull();

  await expect(reveal.getByText("Ready-to-paste MCP config")).toBeVisible();
  const directSnippet = await reveal.locator("pre").textContent();
  expect(directSnippet).toContain(plaintext as string);
  expect(directSnippet).not.toContain("<YOUR_WARDEN_KEY>");

  await reveal.getByRole("tab", { name: "mcp-remote bridge" }).click();
  const bridgeSnippet = await reveal.locator("pre").textContent();
  expect(bridgeSnippet).toContain(plaintext as string);
  expect(bridgeSnippet).not.toEqual(directSnippet);

  // Leave and come back: the one-time reveal must not survive navigation.
  await page.goto("/dashboard");
  await page.goto("/dashboard/api-keys");
  // Keys are a tab strip over one detail pane now, so the key is "listed" as
  // the button that selects it.
  const tab = page.getByRole("button", { name });
  await expect(tab).toBeVisible();
  await expect(page.getByText("Copy this key now")).toHaveCount(0);
  await expect(page.getByText("Ready-to-paste MCP config")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(plaintext as string);

  // The detail pane exposes only non-secret metadata and the placeholder
  // client configuration beside it.
  await tab.click();
  const panel = page.getByRole("region", { name: "Client configuration" });
  await panel.getByText("Copy client config").click();
  await expect(panel.locator("pre")).toContainText("<YOUR_WARDEN_KEY>");
  await expect(panel).not.toContainText(plaintext as string);

  // Deleting is confirmed by the browser now, so the dialog has to be answered
  // or Playwright dismisses it and the key survives.
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Delete key" }).click();
  await expect(page.getByText(name)).toHaveCount(0);
});
