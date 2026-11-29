/* eslint-env serviceworker */
// Action URLs carry a signed, approval-scoped token: a guessable id is no authority.

// Bump when SHELL changes; activate deletes other caches so a stale shell cannot
// outlive a deploy.
const SHELL_CACHE = "warden-shell-v2";

// Not the console itself: a cached approval queue would list decisions that may
// already be made.
const SHELL = [
  "/offline",
  "/brand/warden-mark-light.svg",
  "/icons/icon-192.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL))
      // A precache miss must not block activation: notifications matter more than
      // the offline page.
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name !== SHELL_CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// Brand assets are cache-first so the offline page can draw its mark with no network.
// APIs are never cached: a stale answer from a credential broker is worse than none.
const CACHE_FIRST = /^\/(brand|icons)\//;

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  if (
    event.request.method === "GET" &&
    url.origin === self.location.origin &&
    CACHE_FIRST.test(url.pathname)
  ) {
    event.respondWith(
      caches
        .match(event.request)
        .then((cached) => cached ?? fetch(event.request)),
    );
    return;
  }

  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(async () => {
      const cached = await caches.match("/offline");
      return (
        cached ??
        new Response("Warden is unreachable.", {
          status: 503,
          headers: { "content-type": "text/plain" },
        })
      );
    }),
  );
});

self.addEventListener("push", (event) => {
  const payload = event.data ? event.data.json() : {};
  const { approvalId, title, body, approveUrl, denyUrl, icon, badge, tag } =
    payload;

  event.waitUntil(
    self.registration
      .showNotification(title, {
        body,
        icon,
        badge,
        tag,
        // The agent is blocked until this is answered.
        requireInteraction: true,
        vibrate: [40, 60, 40],
        data: { approvalId, approveUrl, denyUrl, title },
        actions: [
          { action: "approve", title: "Approve" },
          { action: "deny", title: "Deny" },
        ],
      })
      // Also forwarded to open windows: desktops bury the banner behind the window and
      // a foregrounded iOS PWA suppresses it outright.
      .then(() =>
        self.clients.matchAll({ type: "window", includeUncontrolled: true }),
      )
      .then((windows) => {
        for (const client of windows)
          client.postMessage({ type: "warden:approval", payload });
      }),
  );
});

// Best-effort only: there is no session here, and an unauthenticated write could
// rewrite an arbitrary device's row. The page-side reconcile loop is the real fix.
function applicationServerKeyFrom(base64Url) {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keyResponse = await fetch("/api/push/vapid-public-key");
        if (!keyResponse.ok) return;
        const { publicKey } = await keyResponse.json();

        const subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKeyFrom(publicKey),
        });

        const windows = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });
        for (const client of windows) {
          client.postMessage({
            type: "warden:subscription-changed",
            subscription: subscription.toJSON(),
          });
        }
      } catch {}
    })(),
  );
});

self.addEventListener("message", (event) => {
  const { type, tag } = event.data ?? {};
  if (type !== "warden:clear-notification" || !tag) return;

  event.waitUntil(
    self.registration
      .getNotifications({ tag })
      .then((notifications) =>
        Promise.all(notifications.map((notification) => notification.close())),
      ),
  );
});

self.addEventListener("notificationclick", (event) => {
  const { action, notification } = event;
  const { approveUrl, denyUrl } = notification.data ?? {};

  notification.close();

  if (action === "approve" || action === "deny") {
    const url = action === "approve" ? approveUrl : denyUrl;
    if (!url) return;
    // A lock-screen tap gives no other feedback, so silence would look like a lost tap.
    event.waitUntil(
      fetch(url, { method: "POST" })
        .then((response) =>
          self.registration.showNotification(
            response.ok
              ? action === "approve"
                ? "Approved"
                : "Denied"
              : "Warden could not record that",
            {
              body: notification.data?.title ?? "",
              icon: notification.icon,
              badge: notification.badge,
              tag: `${notification.tag}-result`,
              silent: response.ok,
            },
          ),
        )
        .catch(() =>
          self.registration.showNotification("Warden is not reachable", {
            body: "Your decision was not recorded. Open Warden and try again.",
            icon: notification.icon,
            badge: notification.badge,
            tag: `${notification.tag}-result`,
          }),
        ),
    );
    return;
  }

  // Always navigate: focusing a window on another route looks like a dead tap.
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        const existing = clients.find((client) => "focus" in client);
        if (existing) {
          return existing
            .focus()
            .then((focused) => focused.navigate("/dashboard/approvals"));
        }
        return self.clients.openWindow("/dashboard/approvals");
      }),
  );
});
