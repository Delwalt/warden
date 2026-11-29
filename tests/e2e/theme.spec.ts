import { expect, test } from "@playwright/test";

test("theme toggle applies and remembers the light theme", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("warden-theme")) {
      localStorage.setItem("warden-theme", "dark");
    }
  });
  await page.goto("/login");
  await page.getByLabel("Instance password").fill("warden-preview-only");
  await page.getByRole("button", { name: "Sign in" }).click();

  const toggle = page.getByRole("button", { name: "Use light theme" }).first();
  await toggle.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(
    page.getByRole("button", { name: "Use dark theme" }).first(),
  ).toBeVisible();
});
