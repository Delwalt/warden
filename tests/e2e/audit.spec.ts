import Database from "better-sqlite3";
import { expect, test, type Page } from "@playwright/test";

// The ledger sits behind the dashboard session like every other console
// screen, so these have to sign in before they can see a single column.
async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Instance password").fill("warden-preview-only");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard\/approvals$/);
}

test("audit dashboard exposes every required field and filter", async ({
  page,
}) => {
  await signIn(page);
  const response = await page.goto("/dashboard/audit");

  expect(response?.ok()).toBe(true);
  await expect(
    page.getByRole("heading", { name: "Audit & logs" }),
  ).toBeVisible();

  // The ledger is a CSS grid of rows rather than a <table>, so the column
  // heads are the cells of the one row above the records. "Event" appears
  // nowhere else on the screen, which is what makes it a safe anchor for it.
  const columns = page.getByText(/^Event$/i).locator("..");
  for (const heading of ["Time", "Agent", "Tool", "Event", "Outcome"]) {
    await expect(
      columns.getByText(new RegExp(`^${heading}$`, "iu")),
    ).toBeVisible();
  }
  // Redacted arguments and the rule that decided the call no longer have
  // columns of their own — they are written into the Event cell — but the
  // ledger still says on its face that what it holds was redacted at write
  // time and cannot be edited afterwards.
  await expect(
    page.getByText(/immutable · arguments redacted at write time/i),
  ).toBeVisible();

  // Outcome is a row of filter links; the rest is still a GET form.
  for (const label of ["All", "Allowed", "Held", "Refused", "Capped", "Failed"])
    await expect(
      page.getByRole("link", { name: new RegExp(`^${label}$`, "iu") }),
    ).toBeVisible();
  for (const name of ["agent", "tool", "from", "to"]) {
    await expect(page.locator(`[name="${name}"]`)).toBeVisible();
  }
  await expect(page.getByRole("button", { name: /delete/i })).toHaveCount(0);
});

test("audit dashboard applies combined filters through stable query state", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/dashboard/audit");
  // Outcome is picked by following a link, and the form carries the choice
  // forward as a hidden field so the two halves of the filter compose.
  await page.getByRole("link", { name: /^Refused$/iu }).click();
  await expect(page).toHaveURL(/outcome=denied/u);

  await page.locator('[name="tool"]').fill("gmail_send");
  await page.locator('[name="from"]').fill("2026-08-01");
  await page.locator('[name="to"]').fill("2026-08-30");
  await page.getByRole("button", { name: /^Apply$/iu }).click();

  await expect(page).toHaveURL(/tool=gmail_send/u);
  await expect(page).toHaveURL(/outcome=denied/u);
  await expect(page).toHaveURL(/from=2026-08-01/u);
  await expect(page).toHaveURL(/to=2026-08-30/u);
  await expect(page.locator('[name="tool"]')).toHaveValue("gmail_send");
  await expect(page.locator('[name="outcome"]')).toHaveValue("denied");
  await expect(page.locator('[name="from"]')).toHaveValue("2026-08-01");
  await expect(page.locator('[name="to"]')).toHaveValue("2026-08-30");
});

test("audit HTTP surface is authenticated and read-only", async ({ page }) => {
  const anonymous = await page.request.get("/api/audit");
  expect(anonymous.status()).toBe(401);

  await page.goto("/login");
  await page.getByLabel("Instance password").fill("warden-preview-only");
  await page.getByRole("button", { name: "Sign in" }).click();

  const list = await page.request.get("/api/audit");
  expect(list.ok()).toBe(true);
  await expect(list.json()).resolves.toMatchObject({
    records: expect.any(Array),
    pagination: {
      page: 1,
      pageSize: 25,
      total: expect.any(Number),
      totalPages: expect.any(Number),
    },
  });

  const deletion = await page.request.delete("/api/audit");
  expect(deletion.status()).toBe(405);
});

test("failed rows disclose a safe reason without exposing provider text", async ({
  page,
}) => {
  await signIn(page);
  const tool = `qa_failed_tool_${Date.now()}`;
  const database = new Database(process.env.DATABASE_URL!);
  const agent = database
    .prepare("select id from agents order by id limit 1")
    .get() as { id: number };
  database
    .prepare(
      `insert into audit_logs
       (agent_id, tool, params_redacted, outcome, policy_context, timestamp)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      agent.id,
      tool,
      JSON.stringify({ token: "[REDACTED]" }),
      "error",
      JSON.stringify({
        errorCode: "tool_execution_error",
        failureReason: "The connected app refused or failed the request.",
      }),
      Date.now(),
    );
  database.close();

  await page.goto(`/dashboard/audit?tool=${tool}`);
  await page.getByText(/why this failed/iu).click();
  await expect(
    page.getByText("tool_execution_error", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator("p").filter({
      hasText: "The connected app refused or failed the request.",
    }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("provider-secret");
});
