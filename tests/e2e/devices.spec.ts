import { expect, test, type Page } from "@playwright/test";

const dashboardPassword = "warden-preview-only";

const ANDROID_CHROME_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36";
const IOS_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

// An enrolled phone is a hairline-divided row rather than a list item now, and
// the page also carries a drawn mock of a lock-screen notification. The row is
// therefore located as the innermost block that carries both this device's name
// and its own Revoke — the mock has neither, so it can never be mistaken for a
// real device.
function deviceRow(page: Page, name: string) {
  return page
    .locator("div")
    .filter({ hasText: name })
    .filter({ has: page.getByRole("button", { name: "Revoke" }) })
    .last();
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Instance password").fill(dashboardPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard\/approvals$/);
}

// Headless Chromium has no push service, so subscribing is stubbed; the POST
// to /api/devices and the repository behind it are real.
async function stubPushSubscribe(page: Page): Promise<void> {
  await page.route("**/api/push/vapid-public-key", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ publicKey: "QUJDRA" }),
    }),
  );
  await page.addInitScript(() => {
    const fakeSubscription = {
      endpoint: "https://push.example/e2e-endpoint",
      toJSON: () => ({
        endpoint: "https://push.example/e2e-endpoint",
        keys: { p256dh: "e2e-p256dh", auth: "e2e-auth" },
      }),
    };
    const fakeRegistration = {
      pushManager: { subscribe: async () => fakeSubscription },
    };
    Object.defineProperty(window.navigator, "serviceWorker", {
      configurable: true,
      value: {
        ready: Promise.resolve(fakeRegistration),
        register: async () => fakeRegistration,
        // A real ServiceWorkerContainer is an EventTarget, and the console
        // listens on it for push-driven toasts. A stub without these is not a
        // service worker container, and leaving them out took the whole page
        // down rather than the feature that wanted them.
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
  });
}

test.describe.serial("approver devices", () => {
  test("nav links to the devices screen", async ({ page }) => {
    await signIn(page);
    await page.getByRole("link", { name: "Devices" }).click();
    await expect(page).toHaveURL(/\/dashboard\/devices$/);
    await expect(
      page.getByRole("heading", { name: "Approval devices" }),
    ).toBeVisible();
  });

  test("pre-fills a default device name derived from the browser/platform", async ({
    browser,
  }) => {
    const context = await browser.newContext({ userAgent: ANDROID_CHROME_UA });
    const page = await context.newPage();
    await signIn(page);
    await page.goto("/dashboard/devices");
    await expect(page.getByLabel("Device name")).toHaveValue(
      "Chrome on Android",
    );
    await context.close();
  });

  test("enables approvals on Android/Chrome: subscribes, registers, and lists the device", async ({
    browser,
  }) => {
    // Enrolling asks for notification permission from the click before it
    // subscribes, so the context has to stand in for a user who allowed it —
    // a headless browser denies by default, which is a real state this screen
    // reports rather than a failure to enrol.
    const context = await browser.newContext({
      userAgent: ANDROID_CHROME_UA,
      permissions: ["notifications"],
    });
    const page = await context.newPage();
    await stubPushSubscribe(page);
    await signIn(page);
    await page.goto("/dashboard/devices");

    await expect(
      page.getByText("Safari requires Warden on your Home Screen.", {
        exact: false,
      }),
    ).not.toBeVisible();

    const deviceName = `E2E device ${Date.now()}`;
    await page.getByLabel("Device name").fill(deviceName);

    const registerResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/devices"),
    );
    await page.getByRole("button", { name: "Enable approvals" }).click();
    const response = await registerResponse;
    expect(response.ok()).toBe(true);

    const deviceItem = deviceRow(page, deviceName);
    await expect(deviceItem).toBeVisible();
    await expect(deviceItem.locator("time")).toBeVisible();

    const list = await page.request.get("/api/devices");
    const listBody = (await list.json()) as {
      devices: Array<{ id: number; name: string }>;
    };
    // What the device is comes from its browser at enrolment, not from the
    // name typed above — which says nothing about it being a phone.
    expect(listBody.devices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: deviceName,
          kind: "phone",
          platform: "Android",
        }),
      ]),
    );
    const created = listBody.devices.find(
      (device) => device.name === deviceName,
    );
    expect(created).toBeDefined();

    // Revoke: the active row updates without a reload, while the retained
    // history says unmistakably that this phone receives nothing.
    const revokeResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        response.url().includes(`/api/devices/${created!.id}`),
    );
    await deviceRow(page, deviceName)
      .getByRole("button", { name: "Revoke" })
      .click();
    expect((await revokeResponse).status()).toBe(204);
    await expect(page.getByText("No longer receiving")).toBeVisible();
    await page.getByText("No longer receiving").click();
    await expect(page.getByText(deviceName)).toBeVisible();
    await expect(
      page.getByText(/Revoked .* It receives nothing\./u),
    ).toBeVisible();

    const listAfterRevoke = await page.request.get("/api/devices");
    const listAfterRevokeBody = (await listAfterRevoke.json()) as {
      devices: Array<{ id: number; revoked: boolean }>;
    };
    expect(
      listAfterRevokeBody.devices.some((device) => device.id === created!.id),
    ).toBe(true);
    expect(
      listAfterRevokeBody.devices.find((device) => device.id === created!.id)
        ?.revoked,
    ).toBe(true);

    await context.close();
  });

  test("gates iOS Safari behind Add to Home Screen when not installed, and never gates Android/Chrome", async ({
    browser,
  }) => {
    const context = await browser.newContext({ userAgent: IOS_SAFARI_UA });
    const page = await context.newPage();
    await stubPushSubscribe(page);

    let devicesPosted = false;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith("/api/devices")
      ) {
        devicesPosted = true;
      }
    });

    await signIn(page);
    await page.goto("/dashboard/devices");
    await page.getByRole("button", { name: "Enable approvals" }).click();

    await expect(
      page.getByText("Safari requires Warden on your Home Screen.", {
        exact: false,
      }),
    ).toBeVisible();
    expect(devicesPosted).toBe(false);

    await context.close();
  });

  test("does not gate iOS Safari once running as an installed PWA (standalone)", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      userAgent: IOS_SAFARI_UA,
      permissions: ["notifications"],
    });
    const page = await context.newPage();
    await stubPushSubscribe(page);
    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, "standalone", {
        configurable: true,
        value: true,
      });
    });

    await signIn(page);
    await page.goto("/dashboard/devices");

    const registerResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/devices"),
    );
    await page.getByRole("button", { name: "Enable approvals" }).click();
    const response = await registerResponse;
    expect(response.ok()).toBe(true);
    await expect(
      page.getByText(
        "Safari only delivers push notifications to an installed app.",
      ),
    ).not.toBeVisible();

    await context.close();
  });
});
