import { expect, test, type Page } from "@playwright/test";

// Apps → Connections. The screen lists every connection (one account of one
// app), adds new ones through a two-step sheet, and manages each in a pane.

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Instance password").fill("warden-preview-only");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard\/approvals$/);
  await page.goto("/dashboard/apps");
}

function connectionRow(page: Page, name: string) {
  return page
    .getByRole("button")
    .filter({ has: page.getByText(name, { exact: true }) })
    .first();
}

async function openSheet(page: Page) {
  await page.getByRole("button", { name: /^add app$/i }).click();
  const sheet = page.getByRole("dialog");
  await expect(
    sheet.getByRole("heading", { name: "Add an app" }),
  ).toBeVisible();
  return sheet;
}

test("an app that needs no sign-in is listed as such, never as 'Not connected'", async ({
  page,
}) => {
  await signIn(page);
  const row = connectionRow(page, "Status Board");
  await expect(row).toContainText("NO SIGN-IN");
  await expect(row).toContainText("No sign-in needed");
  await row.click();
  await expect(
    page.getByText(/needs no credential · its tools are ready to grant/i),
  ).toBeVisible();
  await expect(
    page.getByText("status_overview", { exact: true }),
  ).toBeVisible();
});

test("Add app shows the catalog with how each app signs in, and searches it", async ({
  page,
}) => {
  await signIn(page);
  const sheet = await openSheet(page);
  for (const [name, signIn] of [
    ["Gmail", "OAuth"],
    ["Google Calendar", "OAuth"],
    ["Slack", "OAuth"],
    ["Gitea", "Token"],
    ["GitHub", "Token"],
    ["Status Board", "No sign-in"],
    ["X", "OAuth"],
  ] as const) {
    const entry = sheet.getByRole("button", { name: new RegExp(`^${name}`) });
    await expect(entry).toBeVisible();
    await expect(entry).toContainText(signIn);
    await expect(entry).toContainText(/\d+ tools · \d+ read · \d+ write/i);
  }
  // QA-only fixtures that are not in the preview's catalog stay out.
  await expect(sheet.getByText("Preview OAuth")).toHaveCount(0);

  await sheet.getByPlaceholder("Search apps").fill("calendar");
  await expect(
    sheet.getByRole("button", { name: /^Google Calendar/ }),
  ).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^Gmail/ })).toHaveCount(0);
});

test("GitHub asks for a fine-grained token and says which permissions to give it", async ({
  page,
}) => {
  await signIn(page);
  const sheet = await openSheet(page);
  await sheet.getByRole("button", { name: /^GitHub/ }).click();
  await expect(sheet.getByText(/fine-grained token/i)).toBeVisible();
  await expect(sheet.getByText(/Pull requests/)).toBeVisible();
  await expect(
    sheet.getByRole("link", { name: /create one/i }),
  ).toHaveAttribute(
    "href",
    "https://github.com/settings/personal-access-tokens/new",
  );
  await expect(sheet.getByLabel("API address")).toHaveValue(
    "https://api.github.com",
  );
});

test("X says it is paid per call before you add it", async ({ page }) => {
  await signIn(page);
  const sheet = await openSheet(page);
  await sheet.getByRole("button", { name: /^X/ }).click();
  await expect(sheet.getByText("Paid per call.")).toBeVisible();
  await expect(sheet.getByText(/\$0\.005 per post read/)).toBeVisible();
});

test("adds a second account of an app under its own name and tool names, then removes it", async ({
  page,
}) => {
  await signIn(page);
  const sheet = await openSheet(page);
  await sheet.getByRole("button", { name: /^Status Board/ }).click();

  // An app that already has a connection asks for a name, and the ID and the
  // tool names follow from it.
  const name = sheet.getByRole("textbox").first();
  await expect(name).toHaveValue("");
  await expect(sheet.getByText(/you already have status board/i)).toBeVisible();
  await name.fill("Status Lab");
  await expect(sheet.getByLabel("ID", { exact: true })).toHaveValue(
    "status_lab",
  );
  await expect(sheet.getByText("status_lab_overview")).toBeVisible();
  await sheet.getByRole("button", { name: /^add status lab$/i }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/added status lab/i)).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 2, name: /Status Lab/ }),
  ).toBeVisible();
  await expect(page.getByText(/ID status_lab/)).toBeVisible();
  await expect(
    page.getByText("status_lab_overview", { exact: true }),
  ).toBeVisible();

  // The agent page offers it as a connection of its own.
  await page.goto("/dashboard/api-keys");
  await page.getByRole("button", { name: "Development Test Agent" }).click();
  await expect(
    page.getByRole("switch", { name: "Grant Status Lab to this agent" }),
  ).toBeVisible();

  // Removing asks first, and says what it takes with it.
  await page.goto("/dashboard/apps");
  await connectionRow(page, "Status Lab").click();
  await page.getByRole("button", { name: /^remove$/i }).click();
  await expect(page.getByText(/every agent loses it/i)).toBeVisible();
  await page.getByRole("button", { name: /^remove status lab$/i }).click();
  await expect(page.getByText(/removed status lab/i)).toBeVisible();
  await expect(connectionRow(page, "Status Lab")).toHaveCount(0);
});

test("refuses a name already in use, on the field it is about", async ({
  page,
}) => {
  await signIn(page);
  const sheet = await openSheet(page);
  await sheet.getByRole("button", { name: /^Relay/ }).click();
  await sheet.getByRole("textbox").first().fill("Status Board");
  await sheet.getByLabel("ID", { exact: true }).fill("relay_other");
  await sheet.getByRole("button", { name: /^add status board$/i }).click();
  await expect(
    sheet.getByText("Another connection already has this name."),
  ).toBeVisible();
});

test("an OAuth app takes its client first, then sends you to choose the account", async ({
  page,
}) => {
  await signIn(page);
  let authorize: URL | null = null;
  await page.route("https://accounts.google.com/**", async (route) => {
    authorize = new URL(route.request().url());
    await route.fulfill({ status: 200, body: "provider" });
  });

  const sheet = await openSheet(page);
  await sheet.getByRole("button", { name: /^Google Calendar/ }).click();
  await expect(sheet.getByRole("textbox").first()).toHaveValue(
    "Google Calendar",
  );
  await expect(sheet.getByLabel("ID", { exact: true })).toHaveValue(
    "google_calendar",
  );
  await sheet.getByLabel("Client ID").fill("qa-client-id");
  await sheet.getByLabel("Client secret").fill("qa-client-secret");
  await sheet
    .getByRole("button", { name: /continue to google calendar/i })
    .click();

  await expect.poll(() => authorize?.hostname).toBe("accounts.google.com");
  const url = authorize as unknown as URL;
  // Asks which account, and keeps consent (Google's refresh token needs it).
  expect(url.searchParams.get("prompt")).toBe("consent select_account");
  expect(url.searchParams.get("client_id")).toBe("qa-client-id");
  expect(url.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
});

test("a sign-in that fails comes back to the page with the reason", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`/api/oauth/callback?state=${"x".repeat(43)}&code=nope`);
  await expect(page).toHaveURL(/\/dashboard\/apps$/);
  await expect(page.getByText(/OAuth state is invalid/i)).toBeVisible();
});
