import { expect, test } from "@playwright/test";

// Warden is installed to a phone's home screen, and every part of that is a
// silent failure: a missing meta tag gives you a bookmark that opens in a
// Safari tab, and a manifest served under the wrong content type is simply
// ignored. Both look exactly like success until you tap the icon.

test("the install contract iOS actually reads is on the page", async ({
  page,
}) => {
  await page.goto("/login");

  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    "/manifest.webmanifest",
  );
  // Safari reads Apple's spelling, not the standardised one Next emits for
  // `appleWebApp.capable`. Without this, Add to Home Screen makes a bookmark.
  await expect(
    page.locator('meta[name="apple-mobile-web-app-capable"]'),
  ).toHaveAttribute("content", "yes");
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
  // The tab icon, which is a different link and was once missing entirely.
  await expect(page.locator('link[rel="icon"]').first()).toBeAttached();
});

test("the manifest is fetchable, unauthenticated, and declares a standalone app", async ({
  request,
}) => {
  // Fetched before any sign-in: an install that needs a session would fail on
  // a phone that has not signed in yet, which is every phone at install time.
  const response = await request.get("/manifest.webmanifest");

  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain(
    "application/manifest+json",
  );
  const manifest = (await response.json()) as {
    display: string;
    start_url: string;
    icons: { sizes: string; purpose?: string }[];
  };
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/dashboard/approvals");
  expect(manifest.icons.map((icon) => icon.sizes)).toContain("512x512");
  expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
});

test("the offline fallback the worker precaches is reachable", async ({
  request,
}) => {
  const response = await request.get("/offline");
  expect(response.status()).toBe(200);
  expect(await response.text()).toContain("Warden is unreachable");
});

// The bottom nav's position went wrong twice by being reasoned about rather
// than measured: `position: fixed; bottom: 0` reads as obviously correct, and
// on an installed iOS app it is not — the viewport it resolves against is not
// the one you see. Asserted against a handset viewport at both content lengths,
// because the whole symptom was that the two disagreed.
test("the bottom nav sits on the bottom edge whatever the content height", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("Instance password").fill("warden-preview-only");
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/dashboard\//);

  const nav = page.getByRole("navigation", { name: "Console" });
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("No viewport to measure against.");

  const bottomEdge = async (): Promise<number> => {
    const box = await nav.boundingBox();
    if (!box) throw new Error("The console nav is not rendered.");
    return box.y + box.height;
  };

  // A short screen: nothing below the fold, so nothing to scroll.
  await page.goto("/dashboard/devices");
  await expect(nav).toBeVisible();
  const short = await bottomEdge();

  // A long one, scrolled to the end — where a nav positioned against the
  // document rather than the screen parts company with it.
  await page.goto("/dashboard/audit");
  await expect(nav).toBeVisible();
  await page.mouse.wheel(0, 4000);
  const long = await bottomEdge();

  expect(short).toBeCloseTo(viewport.height, 0);
  expect(long).toBeCloseTo(viewport.height, 0);

  // The gesture bar's room: present, and not so much that the bar floats.
  const padding = await nav.evaluate((el) =>
    parseFloat(getComputedStyle(el).paddingBottom),
  );
  expect(padding).toBeGreaterThanOrEqual(8);
  expect(padding).toBeLessThanOrEqual(24);
});

// The companion to the nav check, and the regression it missed: making the
// shell a definite-height column gave its children a reason to compete for
// space, and the header lost. A queue long enough to scroll compressed it from
// 116px to 60px and clipped the mark by 27px — visible only with a real queue,
// which is why measuring an empty one proved nothing.
test("the header keeps its height however long the queue is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("Instance password").fill("warden-preview-only");
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/dashboard\//);

  // The inset a notched phone reports, which is the half that made a
  // border-box `min-h-14` floor collapse onto the mark. env() cannot be set
  // from a test, so the padding it feeds is applied directly.
  await page.addStyleTag({ content: "header{padding-top:59px!important}" });

  const header = page.locator("header").first();
  const geometry = async () =>
    header.evaluate((el) => {
      const mark = el.querySelector('img[alt="Warden"]')?.parentElement;
      if (!mark) throw new Error("The header mark is not rendered.");
      return {
        height: el.getBoundingClientRect().height,
        clipped: Math.max(
          0,
          mark.getBoundingClientRect().bottom -
            el.getBoundingClientRect().bottom,
        ),
      };
    });

  const short = await geometry();
  expect(short.clipped).toBe(0);

  // A real queue's worth of cards, which is what makes the column compete.
  await page.locator("main").evaluate((main) => {
    const content = [...main.children].find((el) =>
      el.className.includes("flex-1"),
    );
    if (!content) throw new Error("The content column is not rendered.");
    const filler = document.createElement("div");
    filler.style.height = "2000px";
    content.append(filler);
  });

  const tall = await geometry();
  expect(tall.height).toBeCloseTo(short.height, 0);
  expect(tall.clipped).toBe(0);

  // And it is still chrome, not content: pinned once that queue scrolls.
  await page.locator("main").evaluate((main) => main.scrollTo(0, 1500));
  await expect
    .poll(async () => (await header.boundingBox())?.y)
    .toBeCloseTo(0, 0);
});

// The colour the OS paints the app's window and status bar with. It is set
// from a stored choice rather than prefers-color-scheme, so a media-scoped
// meta cannot track it — and applyTheme, which does track it, only runs inside
// the dashboard shell. Login therefore rendered light under a dark bar.
test("the theme-color meta matches the theme actually rendered", async ({
  page,
}) => {
  const themeColor = () =>
    page.evaluate(() => ({
      meta: document
        .querySelector('meta[name="theme-color"]')
        ?.getAttribute("content")
        ?.toLowerCase(),
      theme: document.documentElement.dataset.theme,
      ground: getComputedStyle(document.body).backgroundColor,
    }));

  // Before any sign-in, and before the dashboard's own theme effect exists.
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/login");
  expect(await themeColor()).toMatchObject({ meta: "#f8fafc", theme: "light" });

  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/login");
  expect(await themeColor()).toMatchObject({ meta: "#16171a", theme: "dark" });

  // And it follows the toggle, which is the whole point.
  await page.getByLabel("Instance password").fill("warden-preview-only");
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/dashboard\//);
  await expect.poll(async () => (await themeColor()).meta).toBe("#16171a");

  await page
    .getByRole("button", { name: /use light theme/i })
    .first()
    .click();
  await expect.poll(async () => (await themeColor()).meta).toBe("#f8fafc");

  // Survives a reload, since the stored choice is read before first paint.
  await page.reload();
  await expect.poll(async () => (await themeColor()).meta).toBe("#f8fafc");
});
