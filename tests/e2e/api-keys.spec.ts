import Database from "better-sqlite3";
import { expect, test } from "@playwright/test";

// The fixture password the end-to-end server is started with
// (playwright.config.ts).
const dashboardPassword = "warden-preview-only";

test("a dashboard-created key authenticates MCP until it is deleted", async ({
  page,
  request,
}) => {
  const name = `QA MCP key ${Date.now()}`;

  await page.goto("/login");
  await page.getByLabel("Instance password").fill(dashboardPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard\/approvals$/);

  await page.goto("/dashboard/api-keys");
  // Issuing is behind a button now: the form is the rare act on this screen,
  // and the two gates are what it is usually opened for.
  await page.getByRole("button", { name: /new agent/i }).click();
  await expect(
    page.getByRole("dialog", { name: /issue an agent key/i }),
  ).toBeVisible();
  await page.getByLabel(/agent name/i).fill(name);
  await page.getByRole("button", { name: /^issue key$/i }).click();

  // The plaintext appears once, in the shown-once band; the detail pane below
  // it shows only the recognition fragment.
  const reveal = page
    .locator("section")
    .filter({ hasText: "Copy this key now" });
  const plaintext = await reveal.locator("code").first().textContent();
  expect(plaintext).toMatch(/^wdn_[A-Za-z0-9_-]{43}$/);
  await expect(page.getByText(name).first()).toBeVisible();

  const database = new Database(process.env.DATABASE_URL!, {
    readonly: true,
  });
  const stored = database
    .prepare("select name, api_key_hash from agents where name = ?")
    .get(name) as { name: string; api_key_hash: string } | undefined;
  database.close();
  expect(stored).toEqual({
    name,
    api_key_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(JSON.stringify(stored)).not.toContain(plaintext);

  await page.reload();
  // After a reload the key is unrecoverable: what remains is the six-character
  // hint, which is enough to match this agent against a config and worth
  // nothing to anyone holding it.
  await expect(reveal).toHaveCount(0);
  await expect(page.getByText(name).first()).toBeVisible();
  await expect(page.locator("code").first()).toHaveText(/^wdn_/);
  await expect(page.locator("body")).not.toContainText(plaintext ?? "");

  const discovery = await request.post("/mcp", {
    headers: {
      authorization: `Bearer ${plaintext}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    },
  });
  expect(discovery.status()).toBe(200);
  const discoveryBody = (await discovery.json()) as {
    result: { tools: Array<{ name: string }> };
  };
  // The key authenticates, and discovers nothing: exposure is a per-agent app
  // grant, so a freshly issued key sees an empty tool set until someone grants
  // it an app. This assertion used to expect gmail_search, from before that
  // gate existed — an inert new key is now the correct answer, and the point of
  // this test is that the key is accepted at all, then refused once deleted.
  expect(Array.isArray(discoveryBody.result.tools)).toBe(true);
  expect(discoveryBody.result.tools).toHaveLength(0);

  // Deleting a key stops its agent mid-flight, so it asks first.
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: /^delete key$/i }).click();
  await expect(page.getByText(name)).toHaveCount(0);

  const rejected = await request.post("/mcp", {
    headers: {
      authorization: `Bearer ${plaintext}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    data: {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    },
  });
  expect(rejected.status()).toBe(401);
});
