"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";

// On desktop the OS banner lands behind the window and a foregrounded iOS PWA
// shows nothing, so the open app raises its own toast. Decisions stay on the card.

type Toast = { key: number; approvalId: number; title: string; body: string };

export function ApprovalToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const payload = event.data?.payload;
      if (event.data?.type !== "warden:approval" || !payload?.title) return;

      window.dispatchEvent(new Event("warden:approvals-changed"));
      setToasts((current) =>
        [
          ...current.filter((t) => t.approvalId !== payload.approvalId),
          {
            key: Date.now(),
            approvalId: payload.approvalId,
            title: String(payload.title),
            body: String(payload.body ?? ""),
          },
        ].slice(-3),
      );
    };
    // A container without `addEventListener` must not take the console down with it.
    const container = navigator.serviceWorker;
    if (typeof container?.addEventListener !== "function") return;
    container.addEventListener("message", onMessage);
    return () => container.removeEventListener("message", onMessage);
  }, []);

  // No timeout: the agent is blocked until this is answered.
  const dismiss = (key: number) =>
    setToasts((current) => current.filter((t) => t.key !== key));

  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 top-3 z-50 flex flex-col items-end gap-2 sm:inset-x-auto sm:top-5 sm:right-5 sm:w-[24rem]"
    >
      {toasts.map((toast) => (
        <div
          key={toast.key}
          className="notch toast-in pointer-events-auto flex w-full items-start gap-3 bg-card px-4 py-3 text-card-fg"
        >
          <Link
            href="/dashboard/approvals"
            onClick={() => dismiss(toast.key)}
            className="min-w-0 flex-1"
          >
            <span className="flex items-center gap-2">
              <span className="size-1.5 bg-hold" />
              <span className="font-mono text-[8.5px] font-bold tracking-[0.18em] uppercase text-card-dim">
                Warden · now
              </span>
            </span>
            <span className="mt-1.5 block truncate text-[15px] font-medium tracking-[-0.02em] text-card-fg">
              {toast.title}
            </span>
            <span className="mt-0.5 block break-words whitespace-pre-line text-[13px] leading-snug text-card-dim">
              {toast.body}
            </span>
          </Link>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => dismiss(toast.key)}
            className="-mt-1 -mr-1 shrink-0 cursor-pointer p-1.5 text-card-faint hover:text-card-fg"
          >
            <X size={14} strokeWidth={2.5} />
          </button>
        </div>
      ))}
    </div>
  );
}
