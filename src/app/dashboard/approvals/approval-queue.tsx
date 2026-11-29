"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ApprovalLists, ApprovalView } from "@/approvals/repository";
import { summarizeCall } from "@/approvals/summary";
import { Button } from "@/components/ui/button";
import {
  EmptyState,
  ErrorState,
  Skeleton,
  StatusPill,
  controlClass,
  type Tone,
} from "@/components/ui/console";
import { cn } from "@/lib/utils";
import {
  clearApprovalNotification,
  reconcileApprovalNotifications,
} from "../devices/push-client";
import { readDashboardData, writeDashboardData } from "../data-cache";

const emptyApprovals: ApprovalLists = { pending: [], history: [] };

const absolute = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});
const clock = new Intl.DateTimeFormat("en", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Seconds since the call arrived is how long an agent has been blocked. */
function heldFor(value: string): string {
  const seconds = Math.max(
    0,
    Math.floor((Date.now() - new Date(value).getTime()) / 1000),
  );
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}H ${String(minutes).padStart(2, "0")}M`;
  return `${minutes}M ${String(seconds % 60).padStart(2, "0")}S`;
}

function when(value: string): string {
  const date = new Date(value);
  const sameDay = new Date().toDateString() === date.toDateString();
  return sameDay
    ? clock.format(date)
    : absolute.format(date).toUpperCase().replace(",", "");
}

interface Settled {
  /** Approved, ran, and the app refused: neither a denial nor a success. */
  status: "approved" | "denied" | "failed";
  note: string;
}

const SETTLE_MS = 2600;

// The only sign a press registered before the server answers. iOS ignores it,
// as iOS does.
const APPROVE_BUZZ = 12;
const REFUSE_BUZZ = [10, 40, 10];

function tap(pattern: number | number[]): void {
  navigator.vibrate?.(pattern);
}

const TONE: Record<ApprovalView["status"], Tone> = {
  pending: "hold",
  approved: "pass",
  denied: "stop",
  expired: "mute",
};

const GLYPH: Record<ApprovalView["status"], string> = {
  pending: "◷",
  approved: "✓",
  denied: "✕",
  expired: "◌",
};

const LABEL: Record<ApprovalView["status"], string> = {
  pending: "waiting",
  approved: "approved",
  denied: "refused",
  expired: "expired",
};

function Fact({
  label,
  children,
  mono,
  last,
}: {
  label: string;
  children: React.ReactNode;
  mono?: boolean;
  last?: boolean;
}) {
  return (
    <div
      className={cn(
        "min-w-0 px-3 py-2.5 sm:px-[18px] sm:py-3",
        last
          ? "col-span-2 border-t border-card-rule sm:col-span-1 sm:border-t-0"
          : "border-r border-card-rule",
      )}
    >
      <div className="font-mono text-[8.5px] font-semibold tracking-[0.18em] uppercase text-card-faint">
        {label}
      </div>
      <div
        className={cn(
          "mt-1.5 break-words",
          mono
            ? "font-mono text-[11px] text-card-warn"
            : "text-sm text-card-fg",
        )}
      >
        {children}
      </div>
    </div>
  );
}

function PendingCard({
  approval,
  index,
  busy,
  refusing,
  reason,
  settled,
  expired,
  onReason,
  onApprove,
  onStartRefuse,
  onCancelRefuse,
  onConfirmRefuse,
}: {
  approval: ApprovalView;
  index: number;
  busy: boolean;
  refusing: boolean;
  reason: string;
  settled: Settled | null;
  expired: boolean;
  onReason: (value: string) => void;
  onApprove: () => void;
  onStartRefuse: () => void;
  onCancelRefuse: () => void;
  onConfirmRefuse: () => void;
}) {
  const { action, target, app } = summarizeCall(
    approval.tool,
    approval.parameters,
  );

  return (
    <article
      data-approval-id={approval.id}
      className={cn(
        "notch-lg enter w-full bg-card text-card-fg",
        settled && "settle",
      )}
      // Capped, so the fifth card isn't left queuing behind the first four like
      // it's at the post office.
      style={{ animationDelay: `${Math.min(index, 4) * 40}ms` }}
    >
      <div className="flex items-center justify-between gap-3 border-b border-card-rule px-4 py-3 sm:px-[18px] sm:py-4">
        {settled ? (
          <StatusPill
            tone={settled.status === "approved" ? "pass" : "stop"}
            solid
            className="tracking-[0.16em]"
          >
            {settled.status === "approved"
              ? "✓ Approved"
              : settled.status === "failed"
                ? "! Approved · call failed"
                : "✕ Refused"}
          </StatusPill>
        ) : expired ? (
          <StatusPill tone="stop" solid className="tracking-[0.16em]">
            ✕ Expired · not run
          </StatusPill>
        ) : (
          <StatusPill tone="hold" solid className="tracking-[0.16em]">
            ◷ Waiting on you
          </StatusPill>
        )}
        <span
          className="font-mono text-[9.5px] tracking-[0.08em] whitespace-nowrap text-card-faint"
          title={absolute.format(new Date(approval.createdAt))}
        >
          {String(index + 1).padStart(3, "0")} / HELD{" "}
          {heldFor(approval.createdAt)}
        </span>
      </div>

      <div className="px-4 pt-4 pb-3 sm:px-[18px] sm:pt-5 sm:pb-[18px]">
        <h3 className="text-[22px] leading-[1.04] font-medium tracking-[-0.04em] text-card-fg sm:text-[30px]">
          {action}
        </h3>
        {target ? (
          <p className="mt-1.5 text-[13px] break-words text-card-dim text-pretty sm:mt-2 sm:text-[15px]">
            {target}
          </p>
        ) : null}
      </div>

      <div className="grid grid-cols-2 border-t border-card-rule sm:grid-cols-[repeat(auto-fit,minmax(128px,1fr))]">
        <Fact label="Agent">{approval.agentName}</Fact>
        <Fact label="Through app">
          {approval.connectionName ?? (
            <span className="capitalize">{approval.app ?? app}</span>
          )}

          {approval.account ? (
            <span className="mt-1 block font-mono text-[9.5px] tracking-[0.04em] break-all text-card-faint">
              {approval.account}
            </span>
          ) : null}
        </Fact>
        <Fact label="Held by rule" mono last>
          {approval.rule ?? approval.tool}
          {/* Rules are often wildcards, so the tool id is shown whenever the rule does not name it. */}
          {approval.rule && approval.rule !== approval.tool ? (
            <span className="mt-1 block font-mono text-[9.5px] tracking-[0.06em] text-card-faint">
              {approval.tool}
            </span>
          ) : null}
        </Fact>
      </div>

      <div className="hidden border-t border-card-rule px-[18px] py-4 sm:block">
        <div className="flex items-center gap-2.5">
          <span className="font-mono text-[8.5px] font-semibold tracking-[0.18em] whitespace-nowrap uppercase text-card-faint">
            Exact arguments · the consent record
          </span>
          <span className="dotted-card h-[5px] min-w-3 flex-1" />
        </div>
        <pre className="mt-2.5 overflow-x-auto bg-card-inset p-3.5 font-mono text-[11.5px] leading-[1.7] whitespace-pre-wrap text-card-inset-fg">
          {JSON.stringify(approval.parameters, null, 2)}
        </pre>
      </div>

      <details className="group border-t border-card-rule sm:hidden">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 font-mono text-[9px] font-semibold tracking-[0.14em] uppercase text-card-faint [&::-webkit-details-marker]:hidden">
          <span>Review exact arguments</span>
          <span className="dotted-card h-[5px] min-w-3 flex-1" />
          <span className="group-open:hidden">+</span>
          <span className="hidden group-open:inline">−</span>
        </summary>
        <pre className="mx-4 mb-3 max-h-40 overflow-auto bg-card-inset p-3 font-mono text-[10.5px] leading-[1.55] whitespace-pre-wrap text-card-inset-fg">
          {JSON.stringify(approval.parameters, null, 2)}
        </pre>
      </details>

      {settled ? (
        <p
          className={cn(
            "border-t border-card-rule px-[18px] py-4 text-[13px] leading-6 text-pretty",
            settled.status === "failed" ? "text-card-danger" : "text-card-dim",
          )}
        >
          {settled.note}
        </p>
      ) : expired ? (
        <p className="border-t border-card-rule px-[18px] py-4 text-[13px] leading-6 text-card-danger text-pretty">
          This request passed its approval window. Warden will not run it.
        </p>
      ) : refusing ? (
        <form
          className="flex flex-col gap-3 border-t border-card-rule px-[18px] py-4"
          onSubmit={(event) => {
            event.preventDefault();
            onConfirmRefuse();
          }}
        >
          <label
            htmlFor={`reason-${approval.id}`}
            className="font-mono text-[8.5px] font-semibold tracking-[0.18em] uppercase text-card-danger"
          >
            Reason returned to the agent · optional
          </label>
          <input
            id={`reason-${approval.id}`}
            autoFocus
            value={reason}
            onChange={(event) => onReason(event.target.value)}
            placeholder="wrong recipient — use the finance alias"
            className={cn(
              controlClass,
              "w-full border-card-edge bg-card-field text-card-fg placeholder:text-card-faint focus:border-card-fg focus-visible:outline-card-fg",
            )}
          />
          <div className="flex flex-wrap gap-px">
            <Button
              type="submit"
              disabled={busy}
              className="bg-stop text-on-stop hover:brightness-110"
              size="lg"
            >
              ✕ {busy ? "Refusing…" : "Refuse and tell the agent"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={busy}
              onClick={onCancelRefuse}
              className="border-card-edge text-card-dim hover:border-card-fg hover:text-card-fg"
            >
              Back
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-px border-t border-card-rule">
          <button
            type="button"
            disabled={busy}
            onClick={onApprove}
            className="flex-2 cursor-pointer bg-pass py-3.5 text-center font-mono text-[10px] font-bold tracking-[0.12em] text-on-pass uppercase transition-[filter,transform] hover:brightness-110 focus-visible:outline-card-fg active:translate-y-px active:brightness-90 disabled:translate-y-0 disabled:opacity-50 sm:py-[17px] sm:text-[11px] sm:tracking-[0.14em]"
          >
            ✓ {busy ? "Approving…" : "Approve this one call"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onStartRefuse}
            className="flex-1 cursor-pointer bg-card-inset py-3.5 text-center font-mono text-[10px] font-bold tracking-[0.12em] text-stop uppercase transition-[background-color,color,transform] hover:bg-stop hover:text-on-stop focus-visible:outline-card-fg active:translate-y-px disabled:translate-y-0 disabled:opacity-50 sm:py-[17px] sm:text-[11px] sm:tracking-[0.14em]"
          >
            ✕ Refuse
          </button>
        </div>
      )}
    </article>
  );
}

function SettledRow({ approval }: { approval: ApprovalView }) {
  const { action, target, app } = summarizeCall(
    approval.tool,
    approval.parameters,
  );
  return (
    // Explicit columns, not `order`, so source order stays the reading order.
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b border-row px-5 py-4 sm:grid-cols-[112px_minmax(0,1fr)_auto]">
      <StatusPill
        tone={TONE[approval.status]}
        className="col-start-1 row-start-1 justify-self-start"
      >
        {GLYPH[approval.status]} {LABEL[approval.status]}
      </StatusPill>
      <div className="col-span-2 col-start-1 row-start-2 flex min-w-0 flex-col gap-1.5 sm:col-span-1 sm:col-start-2 sm:row-start-1">
        <span className="text-[15px] tracking-[-0.015em] break-words text-fg">
          {action}
          {target ? ` — ${target}` : ""}
        </span>
        <span className="font-mono text-[9.5px] tracking-[0.05em] break-words text-faint text-pretty">
          {approval.agentName} ·{" "}
          {approval.connectionName ?? approval.app ?? app}
          {approval.reason ? ` · “${approval.reason}”` : ""}
        </span>
      </div>
      <time
        className="col-start-2 row-start-1 justify-self-end font-mono text-[10.5px] whitespace-nowrap text-faint sm:col-start-3"
        dateTime={approval.createdAt}
        title={absolute.format(new Date(approval.createdAt))}
      >
        {when(approval.createdAt)}
      </time>
    </div>
  );
}

export function ApprovalQueue() {
  const cachedApprovals = readDashboardData<ApprovalLists>("approvals:list");
  const [approvals, setApprovals] = useState<ApprovalLists>(
    cachedApprovals ?? emptyApprovals,
  );
  const [tab, setTab] = useState<"pending" | "past">("pending");
  const [loading, setLoading] = useState(!cachedApprovals);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [refusingId, setRefusingId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [settled, setSettled] = useState<Record<number, Settled>>({});
  const [now, setNow] = useState(() => Date.now());
  // A ref, not state: re-arming the poll on every decision would reset its clock.
  const settling = useRef(0);

  const loadApprovals = useCallback(async (): Promise<void> => {
    const response = await fetch("/api/approvals", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load approvals.");
    const next = (await response.json()) as ApprovalLists;
    setApprovals(next);
    writeDashboardData("approvals:list", next);
    setLoadFailed(false);

    void reconcileApprovalNotifications(
      next.pending.map((approval) => approval.id),
    ).catch(() => {});
  }, []);

  const reload = useCallback(() => {
    if (!readDashboardData("approvals:list")) setLoading(true);
    void loadApprovals()
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [loadApprovals]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    void loadApprovals()
      .catch(() => {
        if (active) setLoadFailed(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const poll = () => {
      if (settling.current > 0) return;
      void loadApprovals().catch(() => setLoadFailed(true));
    };
    const timer = window.setInterval(poll, 15_000);
    const wake = () => {
      if (document.visibilityState === "visible") poll();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", poll);

    window.addEventListener("warden:approvals-changed", poll);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", poll);
      window.removeEventListener("warden:approvals-changed", poll);
    };
  }, [loadApprovals]);

  async function decide(
    id: number,
    decision: "approve" | "deny",
    denialReason?: string,
  ): Promise<void> {
    setBusyId(id);
    setError(null);
    try {
      const response = await fetch(`/api/approvals/${id}/${decision}`, {
        method: "POST",
        headers:
          decision === "deny" ? { "content-type": "application/json" } : {},
        body:
          decision === "deny"
            ? JSON.stringify({ reason: denialReason })
            : undefined,
      });
      // Expiry, a withdrawn grant or a second tap answer 4xx *and* resolve the
      // row; only 5xx leaves it held.
      if (response.status >= 500) throw new Error("Decision failed.");
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        reason?: string;
        failure?: string;
      } | null;

      setRefusingId(null);
      setReason("");

      const outcome: Settled = response.ok
        ? decision === "approve"
          ? body?.failure
            ? {
                status: "failed",
                note: `Approved and sent, but the app refused it: ${body.failure} The agent was given that failure, and this approval is spent — it has to ask again.`,
              }
            : {
                status: "approved",
                note: "Executed with the exact arguments you reviewed. The agent has the result and has carried on.",
              }
          : {
              status: "denied",
              note: denialReason
                ? `Refused. The agent was told: “${denialReason}”`
                : "Refused with no reason given. The agent knows only that you said no.",
            }
        : {
            status: "denied",
            note:
              body?.reason ??
              body?.error ??
              "This could no longer be approved, so it was refused.",
          };

      // Armed before announcing the change, or this screen's own reload would pull
      // the card mid-answer.
      settling.current += 1;
      clearApprovalNotification(id);
      setSettled((current) => ({ ...current, [id]: outcome }));
      window.dispatchEvent(new Event("warden:approvals-changed"));
      window.setTimeout(() => {
        settling.current -= 1;
        setSettled((current) => {
          const next = { ...current };
          delete next[id];
          return next;
        });
        void loadApprovals().catch(() => setLoadFailed(true));
      }, SETTLE_MS);
    } catch {
      setError(
        navigator.onLine
          ? "The decision could not be saved. The call is still held."
          : "You are offline. The decision was not sent, and the call is still held.",
      );
    } finally {
      setBusyId(null);
    }
  }

  const waiting = approvals.pending.filter(
    (approval) =>
      !settled[approval.id] && now < new Date(approval.expiresAt).getTime(),
  ).length;
  const tabs = [
    { id: "pending" as const, label: `Waiting (${waiting})` },
    { id: "past" as const, label: "Past requests" },
  ];

  return (
    <>
      <header className="grain -mx-5 -mt-6 hidden flex-wrap items-end justify-between gap-5 border-b border-line px-5 py-6 lg:flex">
        <div className="flex min-w-0 flex-col gap-2">
          <p className="eyebrow">Warden · review desk</p>
          <h1 className="text-[32px] leading-none font-medium tracking-[-0.035em] text-fg sm:text-[40px]">
            Approvals
          </h1>
          <p className="max-w-[64ch] text-[13.5px] text-mute text-pretty">
            One approval authorises exactly one call. The tap is the approval.
          </p>
        </div>
        <StatusPill tone={waiting ? "hold" : "pass"} solid={Boolean(waiting)}>
          {waiting ? `◷ ${waiting} waiting` : "✓ Queue clear"}
        </StatusPill>
      </header>

      <div
        role="tablist"
        aria-label="Approval views"
        className="-mx-5 -mt-6 mb-6 flex flex-wrap border-b border-line lg:mt-0"
      >
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            onClick={() => setTab(entry.id)}
            className={cn(
              "cursor-pointer border-r border-line px-5 py-3.5 font-mono text-[9.5px] tracking-[0.16em] uppercase",
              tab === entry.id
                ? "bg-card text-card-fg"
                : "text-mute hover:bg-hover",
            )}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {error ? (
        <div className="mb-6">
          <ErrorState title={error} onRetry={() => setError(null)} />
        </div>
      ) : null}

      {tab === "pending" ? (
        <section aria-label="Waiting">
          {loading && approvals.pending.length === 0 && !loadFailed ? (
            <div className="grid gap-5">
              <Skeleton className="h-72" count={2} />
            </div>
          ) : loadFailed && approvals.pending.length === 0 ? (
            <ErrorState
              title="Could not load the queue."
              detail="Warden did not answer. Anything held is still held — nothing was decided."
              onRetry={reload}
            />
          ) : approvals.pending.length === 0 ? (
            <EmptyState title="Nothing is waiting.">
              No agent is blocked right now. New held calls arrive here live and
              on every enrolled phone.
            </EmptyState>
          ) : (
            <div className="grid max-w-[1440px] items-start gap-4 lg:grid-cols-2 2xl:grid-cols-3">
              {approvals.pending.map((approval, index) => (
                <PendingCard
                  key={approval.id}
                  approval={approval}
                  index={index}
                  busy={busyId === approval.id}
                  refusing={refusingId === approval.id}
                  reason={reason}
                  settled={settled[approval.id] ?? null}
                  expired={now >= new Date(approval.expiresAt).getTime()}
                  onReason={setReason}
                  onApprove={() => {
                    tap(APPROVE_BUZZ);
                    void decide(approval.id, "approve");
                  }}
                  onStartRefuse={() => {
                    tap(REFUSE_BUZZ);
                    setRefusingId(approval.id);
                    setReason("");
                  }}
                  onCancelRefuse={() => setRefusingId(null)}
                  onConfirmRefuse={() => {
                    tap(REFUSE_BUZZ);
                    void decide(approval.id, "deny", reason);
                  }}
                />
              ))}
            </div>
          )}
        </section>
      ) : (
        <section aria-label="Past requests" className="-mx-5">
          {loading && approvals.history.length === 0 ? (
            <div className="mx-5 grid gap-3">
              <Skeleton className="h-16" count={3} />
            </div>
          ) : approvals.history.length === 0 ? (
            <div className="mx-5">
              <EmptyState title="No decisions recorded yet." />
            </div>
          ) : (
            approvals.history.map((approval) => (
              <SettledRow key={approval.id} approval={approval} />
            ))
          )}
        </section>
      )}
    </>
  );
}
