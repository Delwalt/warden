"use client";

import { useEffect, useRef } from "react";
import { APPROVAL_NOTIFICATION_TAG, approvalNotificationTag } from "@/push/tag";
import { defaultDeviceName, deviceHints } from "./platform";

// Never subscribes: permission outlives a revoke, so subscribing here would
// silently re-enrol a revoked phone. Enrolling happens on the Devices screen.

const ENROLLED_KEY = "warden:enrolled";
const DEVICE_ID_KEY = "warden:device-id";

// Same-tab listeners never see a `storage` event, so the change is announced.
export const DEVICE_ID_EVENT = "warden:device-id";

export function thisDeviceId(): number | null {
  try {
    const raw = localStorage.getItem(DEVICE_ID_KEY);
    return raw ? Number(raw) : null;
  } catch {
    return null;
  }
}

function rememberDeviceId(id: number): void {
  try {
    localStorage.setItem(DEVICE_ID_KEY, String(id));
  } catch {}
  window.dispatchEvent(new Event(DEVICE_ID_EVENT));
}

function isEnrolled(): boolean {
  try {
    return localStorage.getItem(ENROLLED_KEY) === "1";
  } catch {
    return false;
  }
}

export function setEnrolled(value: boolean): void {
  try {
    if (value) localStorage.setItem(ENROLLED_KEY, "1");
    else localStorage.removeItem(ENROLLED_KEY);
  } catch {}
}

// TypeScript 5's typed-array types reject a plain Uint8Array as a BufferSource.
export function applicationServerKeyFrom(base64Url: string): ArrayBuffer {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return buffer;
}

export async function subscribeThisBrowser(): Promise<PushSubscriptionJSON> {
  const keyResponse = await fetch("/api/push/vapid-public-key");
  const keyBody = (await keyResponse.json()) as
    | { publicKey: string }
    | { error: string };
  if (!keyResponse.ok || !("publicKey" in keyBody)) {
    throw new Error(
      "error" in keyBody ? keyBody.error : "Web push is not configured.",
    );
  }

  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: applicationServerKeyFrom(keyBody.publicKey),
  });
  return subscription.toJSON();
}

type PostResult = "saved" | "revoked" | "unknown" | "failed";

/** Pass `name` only for a new endpoint; without it a known endpoint is a no-op. */
export async function postSubscription(
  subscription: PushSubscriptionJSON,
  name?: string,
): Promise<PostResult> {
  const response = await fetch("/api/devices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      subscription,
      ...(name ? { name } : {}),
      hints: await deviceHints(),
    }),
  });
  // 409: the device was revoked. Stop; re-enrolment must be deliberate.
  if (response.status === 409) {
    setEnrolled(false);
    return "revoked";
  }
  if (response.ok) {
    setEnrolled(true);
    const body = (await response.json().catch(() => null)) as {
      device?: { id?: unknown };
    } | null;
    if (typeof body?.device?.id === "number") rememberDeviceId(body.device.id);
    return "saved";
  }

  return response.status === 400 ? "unknown" : "failed";
}

export function clearApprovalNotification(approvalId: number): void {
  const controller = navigator.serviceWorker?.controller;
  if (typeof controller?.postMessage !== "function") return;
  controller.postMessage({
    type: "warden:clear-notification",
    tag: approvalNotificationTag(approvalId),
  });
}

/** Closes notifications answered elsewhere (other device, the notification itself, expiry). */
export async function reconcileApprovalNotifications(
  pendingIds: readonly number[],
): Promise<void> {
  const ready = navigator.serviceWorker?.ready;
  if (typeof ready?.then !== "function") return;
  const registration = await ready;
  if (typeof registration?.getNotifications !== "function") return;
  const waiting = new Set(pendingIds.map(approvalNotificationTag));
  for (const notification of await registration.getNotifications()) {
    if (
      APPROVAL_NOTIFICATION_TAG.test(notification.tag) &&
      !waiting.has(notification.tag)
    )
      notification.close();
  }
}

export function usePushReconcile(): void {
  const lastSent = useRef<string | null>(null);
  const stopped = useRef(false);

  useEffect(() => {
    const send = async (
      subscription: PushSubscriptionJSON,
      name?: string,
    ): Promise<void> => {
      const endpoint = subscription.endpoint;
      if (stopped.current || !endpoint || lastSent.current === endpoint) return;
      const result = await postSubscription(subscription, name).catch(
        () => "failed" as const,
      );

      if (result === "saved") lastSent.current = endpoint;
      if (result === "revoked") stopped.current = true;
    };

    const reconcile = (): void => {
      if (document.visibilityState !== "visible") return;
      if (typeof Notification === "undefined") return;
      if (Notification.permission !== "granted") return;

      const ready = navigator.serviceWorker?.ready;
      if (typeof ready?.then !== "function") return;
      void ready
        .then((registration) => registration.pushManager?.getSubscription())

        .then((subscription) =>
          subscription ? send(subscription.toJSON()) : undefined,
        )
        .catch(() => {});
    };

    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== "warden:subscription-changed") return;
      const subscription = event.data.subscription as PushSubscriptionJSON;
      // Only a browser that actually enrolled may name a rotated endpoint.
      if (!isEnrolled()) return;
      void send(subscription, defaultDeviceName(navigator.userAgent));
    };

    reconcile();
    document.addEventListener("visibilitychange", reconcile);
    const container = navigator.serviceWorker;
    if (typeof container?.addEventListener === "function") {
      container.addEventListener("message", onMessage);
    }
    return () => {
      document.removeEventListener("visibilitychange", reconcile);
      if (typeof container?.removeEventListener === "function") {
        container.removeEventListener("message", onMessage);
      }
    };
  }, []);
}
