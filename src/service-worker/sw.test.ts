import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const swSource = readFileSync(
  fileURLToPath(new URL("../../public/sw.js", import.meta.url)),
  "utf8",
);

interface FakeSelf {
  addEventListener: (type: string, handler: (event: unknown) => void) => void;
  listeners: Map<string, (event: unknown) => void>;
  skipWaiting: () => void;
  registration: {
    showNotification: ReturnType<typeof vi.fn>;
    getNotifications: ReturnType<typeof vi.fn>;
    pushManager: { subscribe: ReturnType<typeof vi.fn> };
  };
  clients: {
    claim: ReturnType<typeof vi.fn>;
    matchAll: ReturnType<typeof vi.fn>;
    openWindow: ReturnType<typeof vi.fn>;
  };
}

function loadServiceWorker(): {
  self: FakeSelf;
  fetch: ReturnType<typeof vi.fn>;
} {
  const listeners = new Map<string, (event: unknown) => void>();
  const fetchMock = vi.fn().mockResolvedValue(undefined);
  const self: FakeSelf = {
    listeners,
    addEventListener: (type, handler) => listeners.set(type, handler),
    skipWaiting: vi.fn(),
    registration: {
      showNotification: vi.fn().mockResolvedValue(undefined),
      getNotifications: vi.fn().mockResolvedValue([]),
      pushManager: { subscribe: vi.fn() },
    },
    clients: {
      claim: vi.fn().mockResolvedValue(undefined),
      matchAll: vi.fn().mockResolvedValue([]),
      openWindow: vi.fn().mockResolvedValue(undefined),
    },
  };

  // Not a module: sw.js runs as a classic script, so real imports aren't an
  // option here either — atob is the one worker global the handlers need
  // that runInNewContext does not carry over by default.
  runInNewContext(swSource, { self, fetch: fetchMock, console, atob });

  return { self, fetch: fetchMock };
}

function dispatch(
  self: FakeSelf,
  type: string,
  event: Record<string, unknown>,
): Promise<void> {
  const handler = self.listeners.get(type);
  if (!handler) throw new Error(`no listener registered for "${type}"`);
  const waits: Array<Promise<unknown>> = [];
  handler({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
  return Promise.all(waits).then(() => undefined);
}

const samplePayload = {
  approvalId: 42,
  title: "gmail_send requires approval",
  body: "agent-alpha wants to send an email",
  approveUrl: "/api/approvals/42/approve",
  denyUrl: "/api/approvals/42/deny",
};

describe("public/sw.js push handler", () => {
  it("shows a notification with the payload's title, body, and approve/deny actions", async () => {
    const { self } = loadServiceWorker();

    await dispatch(self, "push", { data: { json: () => samplePayload } });

    expect(self.registration.showNotification).toHaveBeenCalledWith(
      samplePayload.title,
      expect.objectContaining({
        body: samplePayload.body,
        actions: [
          { action: "approve", title: "Approve" },
          { action: "deny", title: "Deny" },
        ],
      }),
    );
  });

  it("hands the payload to every open window so the console can alert in-app", async () => {
    const { self } = loadServiceWorker();
    const client = { postMessage: vi.fn() };
    self.clients.matchAll.mockResolvedValue([client]);

    await dispatch(self, "push", { data: { json: () => samplePayload } });

    expect(client.postMessage).toHaveBeenCalledWith({
      type: "warden:approval",
      payload: samplePayload,
    });
  });
});

describe("public/sw.js pushsubscriptionchange handler", () => {
  it("resubscribes with the vapid key and hands the new subscription to open windows", async () => {
    const { self, fetch } = loadServiceWorker();
    fetch.mockImplementation((url: string) =>
      url === "/api/push/vapid-public-key"
        ? Promise.resolve({ ok: true, json: () => ({ publicKey: "abcd" }) })
        : Promise.reject(new Error(`unexpected fetch: ${url}`)),
    );
    const newSubscription = { toJSON: () => ({ endpoint: "https://new" }) };
    self.registration.pushManager.subscribe.mockResolvedValue(newSubscription);
    const client = { postMessage: vi.fn() };
    self.clients.matchAll.mockResolvedValue([client]);

    await dispatch(self, "pushsubscriptionchange", {});

    expect(self.registration.pushManager.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true }),
    );
    expect(client.postMessage).toHaveBeenCalledWith({
      type: "warden:subscription-changed",
      subscription: { endpoint: "https://new" },
    });
  });

  it("does not throw when there is no way to reach the server", async () => {
    const { self, fetch } = loadServiceWorker();
    fetch.mockRejectedValue(new Error("offline"));

    await expect(
      dispatch(self, "pushsubscriptionchange", {}),
    ).resolves.toBeUndefined();
  });
});

describe("public/sw.js message handler", () => {
  it("closes notifications matching the tag the page asks to clear", async () => {
    const { self } = loadServiceWorker();
    const notification = { close: vi.fn() };
    self.registration.getNotifications.mockResolvedValue([notification]);

    await dispatch(self, "message", {
      data: { type: "warden:clear-notification", tag: "warden-approval-42" },
    });

    expect(self.registration.getNotifications).toHaveBeenCalledWith({
      tag: "warden-approval-42",
    });
    expect(notification.close).toHaveBeenCalled();
  });

  it("ignores a message with no tag or of another type", async () => {
    const { self } = loadServiceWorker();

    await dispatch(self, "message", { data: { type: "something-else" } });

    expect(self.registration.getNotifications).not.toHaveBeenCalled();
  });
});

describe("public/sw.js notificationclick handler", () => {
  let self: FakeSelf;
  let fetch: ReturnType<typeof vi.fn>;
  let notification: { close: ReturnType<typeof vi.fn>; data: unknown };

  beforeEach(() => {
    ({ self, fetch } = loadServiceWorker());
    notification = {
      close: vi.fn(),
      data: {
        approvalId: samplePayload.approvalId,
        approveUrl: samplePayload.approveUrl,
        denyUrl: samplePayload.denyUrl,
      },
    };
  });

  it("POSTs to the approve endpoint and closes the notification on the approve action", async () => {
    await dispatch(self, "notificationclick", {
      action: "approve",
      notification,
    });

    expect(fetch).toHaveBeenCalledWith(samplePayload.approveUrl, {
      method: "POST",
    });
    expect(notification.close).toHaveBeenCalled();
  });

  it("POSTs to the deny endpoint and closes the notification on the deny action", async () => {
    await dispatch(self, "notificationclick", { action: "deny", notification });

    expect(fetch).toHaveBeenCalledWith(samplePayload.denyUrl, {
      method: "POST",
    });
    expect(notification.close).toHaveBeenCalled();
  });

  it("resolves the approval without depending on any open client/tab", async () => {
    self.clients.matchAll.mockResolvedValue([]);

    await dispatch(self, "notificationclick", {
      action: "approve",
      notification,
    });

    expect(fetch).toHaveBeenCalledWith(samplePayload.approveUrl, {
      method: "POST",
    });
  });

  it("focuses and navigates an existing window to the queue on a bare tap", async () => {
    const existing = {
      focus: vi.fn(),
      navigate: vi.fn(),
    };
    existing.focus.mockResolvedValue(existing);
    self.clients.matchAll.mockResolvedValue([existing]);

    await dispatch(self, "notificationclick", { notification });

    expect(existing.focus).toHaveBeenCalled();
    expect(existing.navigate).toHaveBeenCalledWith("/dashboard/approvals");
  });

  it("opens the queue directly when no window is open", async () => {
    self.clients.matchAll.mockResolvedValue([]);

    await dispatch(self, "notificationclick", { notification });

    expect(self.clients.openWindow).toHaveBeenCalledWith(
      "/dashboard/approvals",
    );
  });
});
