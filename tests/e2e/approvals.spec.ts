import { expect, test, type Page } from "@playwright/test";

const dashboardPassword = "warden-preview-only";

type Approval = {
  id: number | string;
  agentName: string;
  tool: string;
  parameters: unknown;
};

// Resolving an approval requires an identity: the browser
// only reaches the Approve/Deny controls behind the login redirect, so a real
// human always carries a session cookie on the POST. Sign in first so the
// page (and page.request) present that session, exercising the authorized path
// a real client always uses rather than the unauthenticated one it never does.
async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Instance password").fill(dashboardPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard\/approvals$/);
}

async function pendingApprovals(page: Page): Promise<Approval[]> {
  const response = await page.request.get("/api/approvals");
  expect(response.ok()).toBe(true);

  const body: unknown = await response.json();
  expect(body).toMatchObject({
    pending: expect.any(Array),
    history: expect.any(Array),
  });
  return (body as { pending: Approval[] }).pending;
}

async function decisionId(
  page: Page,
  action: "approve" | "deny",
): Promise<string> {
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new RegExp(`/api/approvals/([^/]+)/${action}$`).test(response.url()),
  );

  const label =
    action === "approve" ? /^✓ approve this one call$/i : /^✕ refuse$/i;
  await page.getByRole("button", { name: label }).first().click();
  if (action === "deny") {
    // Refusing is a two-step on the card itself: the action bar is replaced by
    // an optional reason, and the second press is the one that resolves it.
    await page
      .getByRole("button", { name: /refuse and tell the agent/i })
      .first()
      .click();
  }
  const response = await responsePromise;
  expect(response.ok()).toBe(true);

  const match = response
    .url()
    .match(/\/api\/approvals\/([^/]+)\/(?:approve|deny)$/);
  expect(match).not.toBeNull();
  return match![1];
}

test.describe.serial("approval queue", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test("lists complete pending request details and actions", async ({
    page,
  }) => {
    const approvals = await pendingApprovals(page);
    expect(approvals.length).toBeGreaterThanOrEqual(4);

    await page.goto("/dashboard/approvals");
    await expect(
      page.getByRole("tab", {
        name: new RegExp(`waiting \\(${approvals.length}\\)`, "i"),
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("tab", { name: /past requests/i }),
    ).toBeVisible();

    for (const approval of approvals) {
      const card = page.locator(`article[data-approval-id="${approval.id}"]`);
      await expect(
        card.getByText(approval.agentName, { exact: true }),
      ).toBeVisible();
      await expect(
        card.getByText(approval.tool, { exact: true }),
      ).toBeVisible();
      await expect(card.locator("pre:visible")).toHaveText(
        JSON.stringify(approval.parameters, null, 2),
      );
    }

    await expect(
      page.getByRole("button", { name: /^✓ approve this one call$/i }),
    ).toHaveCount(approvals.length);
    await expect(page.getByRole("button", { name: /^✕ refuse$/i })).toHaveCount(
      approvals.length,
    );
    // How long each agent has been blocked, one per held call.
    await expect(page.getByText(/^\d{3} \/ HELD /)).toHaveCount(
      approvals.length,
    );
  });

  test("keeps a mobile decision in view and folds exact arguments", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard/approvals");

    const firstCard = page.locator("article").first();
    await expect(firstCard.getByText("Review exact arguments")).toBeVisible();
    await expect(firstCard.locator("pre:visible")).toHaveCount(0);
    await expect(
      firstCard.getByRole("button", { name: /^✓ approve this one call$/i }),
    ).toBeInViewport();

    await firstCard.getByText("Review exact arguments").click();
    await expect(firstCard.locator("pre:visible")).toBeVisible();
  });

  test("approves a request and persists the resolution", async ({ page }) => {
    await page.goto("/dashboard/approvals");
    const id = await decisionId(page, "approve");

    await page.reload();
    await page.getByRole("tab", { name: /past requests/i }).click();
    await expect(page.getByText(/✓ approved/i).first()).toBeVisible();

    expect(
      (await pendingApprovals(page)).some(
        (approval) => String(approval.id) === id,
      ),
    ).toBe(false);
  });

  test("refuses with a reason and persists it", async ({ page }) => {
    await page.goto("/dashboard/approvals");
    await page
      .getByRole("button", { name: /^✕ refuse$/i })
      .first()
      .click();
    // The reason is asked for on the card, under the arguments it refers to,
    // rather than in a modal that covers them.
    await expect(
      page.getByLabel(/reason returned to the agent/i),
    ).toBeVisible();
    await page
      .getByLabel(/reason returned to the agent/i)
      .fill("Outside approved scope");

    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/deny"),
    );
    await page
      .getByRole("button", { name: /refuse and tell the agent/i })
      .click();
    const response = await responsePromise;
    expect(response.ok()).toBe(true);
    const id = response.url().match(/\/api\/approvals\/([^/]+)\/deny$/)?.[1];
    expect(id).toBeTruthy();

    await page.reload();
    await page.getByRole("tab", { name: /past requests/i }).click();
    await expect(page.getByText(/✕ refused/i).first()).toBeVisible();
    await expect(
      page.getByText("Outside approved scope", { exact: false }),
    ).toBeVisible();
  });

  test("refuses without requiring a reason", async ({ page }) => {
    await page.goto("/dashboard/approvals");
    await page
      .getByRole("button", { name: /^✕ refuse$/i })
      .first()
      .click();
    await expect(page.getByLabel(/reason returned to the agent/i)).toHaveValue(
      "",
    );

    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/deny"),
    );
    await page
      .getByRole("button", { name: /refuse and tell the agent/i })
      .click();
    const response = await responsePromise;
    expect(response.ok()).toBe(true);
  });

  test("deny API accepts an empty request body", async ({ page }) => {
    const [approval] = await pendingApprovals(page);
    expect(approval).toBeTruthy();

    // page.request shares the signed-in session cookie; the resolve route now
    // authenticates, so an identity-less API call would be a 401.
    const response = await page.request.post(
      `/api/approvals/${approval.id}/deny`,
      { data: undefined },
    );
    expect(response.ok()).toBe(true);
  });
});
