import { openDatabase } from "@/db/client";
import Link from "next/link";
import type { ReactNode } from "react";
import { parseAuditQuery } from "../../../audit/http";
import {
  listAuditAgents,
  queryAuditLogs,
  type AuditRecord,
} from "../../../audit/query";
import {
  PageHeader,
  DesktopOnly,
  StatusPill,
  fieldClass,
  type Tone,
} from "@/components/ui/console";
import { cn } from "@/lib/utils";
import { redactParams } from "@/audit/logger";

interface AuditPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const OUTCOME: Record<string, { tone: Tone; glyph: string; label: string }> = {
  success: { tone: "pass", glyph: "✓", label: "allowed" },
  denied: { tone: "stop", glyph: "✕", label: "refused" },
  error: { tone: "stop", glyph: "!", label: "failed" },
  rate_limited: { tone: "hold", glyph: "◷", label: "capped" },
  pending: { tone: "hold", glyph: "◷", label: "held" },
};

const FILTERS: { value: string; label: string }[] = [
  { value: "", label: "All" },
  { value: "success", label: "Allowed" },
  { value: "pending", label: "Held" },
  { value: "denied", label: "Refused" },
  { value: "rate_limited", label: "Capped" },
  { value: "error", label: "Failed" },
];

function event(record: AuditRecord): string {
  const rule = record.policyContext.ruleMatched;
  const named =
    typeof rule === "string" && rule.length > 0 ? `“${rule}”` : null;
  switch (record.outcome) {
    case "success":
      return named ? `allowed by rule ${named}` : "allowed";
    case "denied":
      return named
        ? `refused by rule ${named}`
        : "no rule matched — refused by default";
    case "rate_limited": {
      const resets = record.policyContext.resetsAt;
      const when = typeof resets === "string" ? ` · resets ${resets}` : "";
      return `${named ? `cap reached on rule ${named}` : "cap reached"}${when}`;
    }
    case "pending":
      return named
        ? `held for your approval — rule ${named}`
        : "held for your approval";
    case "error":
      return "allowed, then the call itself failed";
    default:
      return record.outcome.replaceAll("_", " ");
  }
}

function failureDetail(record: AuditRecord): {
  code: string | null;
  message: string;
} | null {
  if (!["denied", "rate_limited", "error"].includes(record.outcome)) {
    return null;
  }
  const context = redactParams(record.policyContext);
  const code = typeof context.errorCode === "string" ? context.errorCode : null;
  if (typeof context.failureReason === "string") {
    return { code, message: context.failureReason };
  }
  if (typeof context.reason === "string") {
    return { code: code ?? "policy_denied", message: context.reason };
  }
  if (record.outcome === "rate_limited") {
    const reset =
      typeof context.resetsAt === "string"
        ? ` Try again after ${context.resetsAt}.`
        : "";
    return {
      code: "rate_limited",
      message: `The configured cap was reached.${reset}`,
    };
  }
  return {
    code,
    message:
      record.outcome === "denied"
        ? "No matching rule permitted this request."
        : "This older record did not retain a provider error message.",
  };
}

function one(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function href(
  values: Record<string, string | string[] | undefined>,
  overrides: Record<string, string>,
): string {
  const params = new URLSearchParams();
  for (const key of ["agent", "tool", "outcome", "from", "to", "pageSize"]) {
    const value = one(values[key]);
    if (value) params.set(key, value);
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return `/dashboard/audit?${params.toString()}`;
}

const stamp = new Intl.DateTimeFormat("en", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const day = new Intl.DateTimeFormat("en", { day: "2-digit", month: "short" });

const COLUMNS =
  "grid grid-cols-[76px_96px_minmax(0,1.1fr)_minmax(0,1.7fr)_112px] items-center gap-4 px-5";

export default async function AuditPage({
  searchParams,
}: AuditPageProps): Promise<ReactNode> {
  const values = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    const normalized = one(value);
    if (normalized) params.set(key, normalized);
  }
  const query = parseAuditQuery(params) ?? { page: 1, pageSize: 25 };
  const { database, close } = openDatabase();

  try {
    const result = queryAuditLogs(database, query);
    const agentOptions = listAuditAgents(database);
    const outcome = one(values.outcome);

    return (
      <DesktopOnly what="The audit ledger">
        <PageHeader
          eyebrow="Warden · ledger"
          title="Audit &amp; logs"
          blurb="Every governed call, allowed or refused. Written once, at the moment of the call, and editable by nobody."
          aside={
            <StatusPill tone="mute">
              {result.pagination.total} records
            </StatusPill>
          }
        />

        <div className="-mx-5 border-t border-line">
          <div className="flex flex-wrap items-stretch border-b border-line">
            {FILTERS.map((filter) => (
              <Link
                key={filter.value || "all"}
                href={href(values, { outcome: filter.value, page: "1" })}
                className={cn(
                  "border-r border-line px-4 py-3 font-mono text-[9px] tracking-[0.14em] whitespace-nowrap uppercase",
                  outcome === filter.value
                    ? "bg-fg text-ground"
                    : "text-mute hover:bg-hover",
                )}
              >
                {filter.label}
              </Link>
            ))}

            {/* A GET form keeps the screen server-rendered and linkable. */}
            <form className="flex min-w-0 flex-1 flex-wrap items-stretch">
              {outcome ? (
                <input type="hidden" name="outcome" value={outcome} />
              ) : null}
              <label className="sr-only" htmlFor="audit-agent">
                Agent
              </label>
              <select
                id="audit-agent"
                name="agent"
                defaultValue={one(values.agent)}
                className={cn(
                  fieldClass,
                  "w-auto min-w-[9rem] border-0 border-l border-line bg-inset py-3 text-[9.5px] tracking-[0.1em] uppercase",
                )}
              >
                <option value="">All agents</option>
                {agentOptions.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </select>
              <label className="sr-only" htmlFor="audit-tool">
                Tool
              </label>
              <input
                id="audit-tool"
                name="tool"
                defaultValue={one(values.tool)}
                placeholder="TOOL, EXACTLY"
                className={cn(
                  fieldClass,
                  "min-w-[11rem] flex-1 border-0 border-l border-line bg-inset py-3 text-[9.5px] tracking-[0.1em] uppercase",
                )}
              />
              <label className="sr-only" htmlFor="audit-from">
                From
              </label>
              <input
                id="audit-from"
                type="date"
                name="from"
                defaultValue={one(values.from)}
                className={cn(
                  fieldClass,
                  "w-auto border-0 border-l border-line bg-inset py-3 text-[9.5px] tracking-[0.1em] uppercase",
                )}
              />
              <label className="sr-only" htmlFor="audit-to">
                To
              </label>
              <input
                id="audit-to"
                type="date"
                name="to"
                defaultValue={one(values.to)}
                className={cn(
                  fieldClass,
                  "w-auto border-0 border-l border-line bg-inset py-3 text-[9.5px] tracking-[0.1em] uppercase",
                )}
              />
              <button className="cursor-pointer border-l border-line bg-accent px-4 font-mono text-[9px] font-bold tracking-[0.14em] text-on-accent uppercase transition-[filter,transform] hover:brightness-110 active:translate-y-px active:brightness-90">
                Apply
              </button>
            </form>
          </div>

          <div
            className={cn(
              COLUMNS,
              "border-b border-line py-3 font-mono text-[8.5px] tracking-[0.18em] text-faint uppercase",
            )}
          >
            <span>Time</span>
            <span>Agent</span>
            <span>Tool</span>
            <span>Event</span>
            <span>Outcome</span>
          </div>

          {result.records.map((record) => {
            const status = OUTCOME[record.outcome] ?? {
              tone: "mute" as Tone,
              glyph: "·",
              label: record.outcome.replaceAll("_", " "),
            };
            const failure = failureDetail(record);
            return (
              <div
                key={record.id}
                className={cn(
                  COLUMNS,
                  "border-b border-row py-3 hover:bg-hover",
                )}
              >
                <span
                  className="font-mono text-[10.5px] text-faint"
                  title={record.timestamp.toISOString()}
                >
                  {stamp.format(record.timestamp)}
                </span>
                <span className="truncate text-[13px] text-dim">
                  {record.agentName}
                </span>
                <span className="truncate font-mono text-[10.5px] text-mute">
                  {record.tool}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[12.5px] text-mute">
                    {event(record)}
                  </span>
                  {/* Redacted at write time, so this is all there has ever been. */}
                  <span
                    className="mt-0.5 block truncate font-mono text-[9.5px] text-ghost"
                    title={JSON.stringify(record.paramsRedacted)}
                  >
                    {JSON.stringify(record.paramsRedacted)}
                  </span>
                  {failure ? (
                    <details className="group mt-1.5">
                      <summary className="w-fit cursor-pointer list-none font-mono text-[9px] tracking-[0.1em] uppercase text-stop hover:underline [&::-webkit-details-marker]:hidden">
                        Why this failed <span aria-hidden="true">↓</span>
                      </summary>
                      <p className="mt-1.5 border-l-2 border-l-stop bg-stop/5 px-2.5 py-2 text-[11.5px] leading-5 text-dim">
                        {failure.code ? (
                          <code className="mr-2 font-mono text-[9.5px] text-stop">
                            {failure.code}
                          </code>
                        ) : null}
                        {failure.message}
                      </p>
                    </details>
                  ) : null}
                </span>
                <StatusPill tone={status.tone} className="justify-self-start">
                  {status.glyph} {status.label}
                </StatusPill>
              </div>
            );
          })}

          {result.records.length === 0 ? (
            <p className="px-5 py-12 text-center font-mono text-[10px] tracking-[0.12em] uppercase text-faint">
              {result.pagination.total === 0
                ? "No tool call has been recorded yet."
                : "No record matches these filters."}
            </p>
          ) : null}

          <nav
            className="flex items-center justify-between gap-4 px-5 py-4"
            aria-label="Audit pagination"
          >
            <span className="font-mono text-[9px] tracking-[0.12em] uppercase text-ghost">
              {result.records.length} of {result.pagination.total} entries ·
              immutable · arguments redacted at write time
            </span>
            <span className="flex items-center gap-3">
              {result.pagination.page > 1 ? (
                <Link
                  href={href(values, {
                    page: String(result.pagination.page - 1),
                  })}
                  className="border border-edge px-4 py-2 font-mono text-[9px] tracking-[0.14em] text-dim uppercase hover:border-fg hover:text-fg"
                >
                  ← Newer
                </Link>
              ) : null}
              <span className="font-mono text-[9px] tracking-[0.12em] text-faint uppercase">
                {day.format(new Date())} · page {result.pagination.page} of{" "}
                {Math.max(result.pagination.totalPages, 1)}
              </span>
              {result.pagination.page < result.pagination.totalPages ? (
                <Link
                  href={href(values, {
                    page: String(result.pagination.page + 1),
                  })}
                  className="bg-fg px-4 py-2 font-mono text-[9px] tracking-[0.14em] text-ground uppercase hover:brightness-110"
                >
                  Older →
                </Link>
              ) : null}
            </span>
          </nav>
        </div>
      </DesktopOnly>
    );
  } finally {
    close();
  }
}
