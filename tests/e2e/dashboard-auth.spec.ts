import { expect, test } from "@playwright/test";

const sessionCookieName = "warden_dashboard_session";

test("protected dashboard routes redirect anonymous visitors to the password prompt", async ({
  page,
}) => {
  for (const route of ["/dashboard/approvals", "/dashboard/audit"]) {
    await page.goto(route);

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(
      page.getByText("Enter the instance password to continue."),
    ).toBeVisible();
    // Nothing of the console leaks onto the password prompt: neither the
    // screen that was asked for nor the shell that frames every console page.
    await expect(page.getByRole("heading", { name: "Approvals" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("navigation", { name: "Console" })).toHaveCount(
      0,
    );
  }
});

test("an incorrect password is denied without issuing a dashboard session", async ({
  page,
  context,
}) => {
  await page.goto("/login");
  await page
    .getByLabel("Instance password")
    .fill("definitely-incorrect-password");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/login\?error=invalid-password$/);
  await expect(page.getByText("Incorrect password.")).toBeVisible();
  expect(
    (await context.cookies()).find(
      (cookie) => cookie.name === sessionCookieName,
    ),
  ).toBeUndefined();

  await page.goto("/dashboard/approvals");
  await expect(page).toHaveURL(/\/login$/);
});
