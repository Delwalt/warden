import { expect, test } from "@playwright/test";

test("root path redirects unauthenticated visitors to login", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});

test("root path redirects authenticated visitors to dashboard", async ({
  page,
}) => {
  // Log in first
  await page.goto("/login");
  await page.getByLabel("Instance password").fill("warden-preview-only");
  await page.getByRole("button", { name: "Sign in" }).click();

  // Verify login succeeded
  await expect(page).toHaveURL(/\/dashboard\/approvals$/);

  // Now navigate to root and verify it redirects to dashboard
  await page.goto("/");
  await expect(page).toHaveURL(/\/dashboard\/approvals$/);
});
