"use client";

import type { PolicyDocument } from "@/policy/document";
import {
  appDecision,
  ruleFor,
  toolsWithoutRule,
  type RuleConnection,
  type RuleDecision,
} from "@/policy/rule-builder";
import { controlClass, StatusPill, Switch } from "@/components/ui/console";
import { cn } from "@/lib/utils";
import { ChevronDown } from "lucide-react";

// The JSON stays authoritative: this reads from and writes into it, never a second
// source of truth.

export interface RuleBuilderApp {
  id: string;
  name: string;
  appName?: string;
  account?: string | null;
  status: "connected" | "disconnected" | "not-required";
  granted: boolean;
  tools: string[];
  alwaysAsk?: string[];
  /** A first connection's rules omit the connection; any other's must name it. */
  isFirst?: boolean;
  cost?: string | null;
}

function scopeOf(app: RuleBuilderApp): RuleConnection {
  return app.isFirst === false ? app.id : undefined;
}

const DECISIONS: {
  value: RuleDecision;
  label: string;
  tone: string;
  note: string;
}[] = [
  {
    value: "allow",
    label: "Allow",
    tone: "bg-pass text-on-pass",
    note: "Runs without asking",
  },
  {
    value: "require-approval",
    label: "Ask",
    tone: "bg-hold text-ground",
    note: "Holds and reaches your phone",
  },
  {
    value: "rate-limit",
    label: "Cap",
    tone: "bg-hold text-ground",
    note: "Runs until the cap, then holds",
  },
  {
    value: "deny",
    label: "Refuse",
    tone: "bg-stop text-ground",
    note: "Refused, and the agent is told why",
  },
];

const NO_RULE = "No rule — refused by default, silently";

// Cap is per tool only: one daily limit stamped across an app's tools would be a
// guess for all but one.
const APP_OMITS: RuleDecision[] = ["rate-limit"];

function DecisionChips({
  omit = [],
  selected,
  disabled,
  subject,
  onPick,
  onClear,
}: {
  omit?: RuleDecision[];
  selected: RuleDecision | null | undefined;
  disabled: boolean;
  subject: string;
  onPick: (decision: RuleDecision) => void;
  onClear: () => void;
}) {
  return (
    <span
      className="flex flex-none gap-px"
      role="group"
      aria-label={`Decision for ${subject}`}
    >
      {DECISIONS.map((choice) => {
        if (omit.includes(choice.value))
          return (
            <span
              key={choice.value}
              aria-hidden="true"
              className="invisible px-2.5 py-1.5 font-mono text-[9px] tracking-[0.08em] uppercase"
            >
              {choice.label}
            </span>
          );
        const on = selected === choice.value;
        return (
          <button
            key={choice.value}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            title={
              on ? "Selected — press again to remove the rule" : choice.note
            }
            onClick={() => (on ? onClear() : onPick(choice.value))}
            className={cn(
              "cursor-pointer px-2.5 py-1.5 font-mono text-[9px] tracking-[0.08em] uppercase transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              on
                ? choice.tone
                : "text-faint shadow-[inset_0_0_0_1px_var(--w-edge)] hover:text-fg hover:shadow-[inset_0_0_0_1px_var(--w-mute)]",
            )}
          >
            {choice.label}
          </button>
        );
      })}
    </span>
  );
}

function ToolRow({
  tool,
  connection,
  document,
  disabled,
  alwaysAsks,
  onDecision,
  onClear,
  onDetail,
}: {
  tool: string;
  connection: RuleConnection;
  document: PolicyDocument | null;
  disabled: boolean;
  alwaysAsks: boolean;
  onDecision: (
    tool: string,
    decision: RuleDecision,
    connection: RuleConnection,
  ) => void;
  onClear: (tool: string, connection: RuleConnection) => void;
  onDetail: (
    tool: string,
    detail: { reason?: string; limit?: number },
    connection: RuleConnection,
  ) => void;
}) {
  const rule = document ? ruleFor(document, tool, connection) : null;
  const active = DECISIONS.find((choice) => choice.value === rule?.decision);
  // An allow rule cannot skip a tool's own approval floor.
  const note =
    alwaysAsks && rule?.decision === "allow"
      ? "Asks first anyway — this tool always needs approval"
      : (active?.note ?? NO_RULE);

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-b border-row px-5 py-2.5">
      <span className="flex min-w-[12rem] flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-[12.5px] text-fg">
            {tool}
          </span>
          {alwaysAsks ? (
            <span
              title="The app marks this tool as always needing approval. A rule can refuse or cap it, never skip the approval."
              className="shrink-0 font-mono text-[8.5px] tracking-[0.12em] text-hold uppercase shadow-[inset_0_0_0_1px_currentColor] px-1.5 py-0.5"
            >
              Always asks
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "font-mono text-[9.5px] tracking-[0.06em] uppercase",
            rule?.decision === "deny"
              ? "text-stop"
              : rule?.decision === "allow" && !alwaysAsks
                ? "text-pass"
                : rule
                  ? "text-hold"
                  : "text-ghost",
          )}
        >
          {note}
        </span>
      </span>

      {rule?.decision === "deny" ? (
        <input
          aria-label={`Refusal reason for ${tool}`}
          value={rule.reason}
          onChange={(event) =>
            onDetail(tool, { reason: event.target.value }, connection)
          }
          placeholder="Reason the agent is told"
          className={cn(controlClass, "h-8 w-full py-0 sm:w-56")}
        />
      ) : null}
      {rule?.decision === "rate-limit" ? (
        <label className="flex items-center gap-2 font-mono text-[9px] tracking-[0.1em] uppercase text-faint">
          <input
            type="number"
            min={1}
            aria-label={`Daily limit for ${tool}`}
            value={rule.limit}
            onChange={(event) =>
              onDetail(
                tool,
                { limit: Number(event.target.value) || 1 },
                connection,
              )
            }
            className={cn(controlClass, "h-8 w-16 py-0")}
          />
          per day
        </label>
      ) : null}

      <DecisionChips
        selected={rule?.decision}
        disabled={disabled}
        subject={tool}
        onPick={(decision) => onDecision(tool, decision, connection)}
        onClear={() => onClear(tool, connection)}
      />
    </li>
  );
}

export function RuleBuilderPanel({
  document,
  apps,
  onToggleGrant,
  onApplyToAll,
  onClearAll,
  onDecision,
  onClear,
  onDetail,
}: {
  document: PolicyDocument | null;
  apps: RuleBuilderApp[];
  onToggleGrant: (connection: string) => void;
  onApplyToAll: (
    tools: string[],
    decision: RuleDecision,
    connection: RuleConnection,
  ) => void;
  onClearAll: (tools: string[], connection: RuleConnection) => void;
  onDecision: (
    tool: string,
    decision: RuleDecision,
    connection: RuleConnection,
  ) => void;
  onClear: (tool: string, connection: RuleConnection) => void;
  onDetail: (
    tool: string,
    detail: { reason?: string; limit?: number },
    connection: RuleConnection,
  ) => void;
}) {
  const disabled = document === null;

  return (
    <section aria-label="Rule builder">
      {disabled ? (
        <p className="border-b border-line border-l-2 border-l-hold bg-hold/5 px-5 py-3 font-mono text-[10px] tracking-[0.1em] uppercase text-hold">
          Fix the errors in the rule text below to use these controls.
        </p>
      ) : null}

      {apps.length === 0 ? (
        <p className="px-5 py-8 text-center font-mono text-[10px] tracking-[0.1em] uppercase text-faint">
          Nothing is connected yet. Add an app on the Apps page, then choose
          here which connections this agent may use.
        </p>
      ) : (
        <div>
          {apps.map((app) => {
            const scope = scopeOf(app);
            const allDecision = document
              ? appDecision(document, app.tools, scope)
              : null;
            const alwaysAsk = new Set(app.alwaysAsk ?? []);
            // A tool with no rule is refused silently, so a tool added after the
            // rules were written is flagged here.
            const unruled =
              document && app.granted
                ? toolsWithoutRule(document, app.tools, scope)
                : 0;
            return (
              <details key={app.id} className="group border-b border-line">
                <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 bg-inset px-5 py-2.5 hover:bg-hover [&::-webkit-details-marker]:hidden">
                  <span
                    role="presentation"
                    className="flex shrink-0 items-center"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Switch
                      checked={app.granted}
                      onChange={() => onToggleGrant(app.id)}
                      label={`Grant ${app.name} to this agent`}
                    />
                  </span>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-mono text-[9px] tracking-[0.16em] uppercase text-fg">
                      {app.name}
                    </span>

                    {app.account ? (
                      <span className="truncate font-mono text-[9px] tracking-[0.04em] text-faint">
                        {app.account}
                      </span>
                    ) : null}
                  </span>
                  <span className="dotted h-[5px] min-w-3 flex-1" />
                  <span className="font-mono text-[9px] tracking-[0.12em] uppercase text-faint">
                    {app.status === "disconnected"
                      ? "Not connected"
                      : app.granted
                        ? "Visible"
                        : "Hidden"}
                  </span>
                  <StatusPill
                    tone={unruled ? "hold" : app.granted ? "pass" : "mute"}
                  >
                    {unruled
                      ? `${unruled} of ${app.tools.length} with no rule`
                      : `${app.tools.length} tools`}
                  </StatusPill>
                  <ChevronDown
                    aria-hidden="true"
                    size={14}
                    className="text-faint transition-transform group-open:rotate-180"
                  />
                </summary>
                {app.cost ? (
                  <p className="border-b border-row border-l-2 border-l-hold bg-hold/5 px-5 py-2.5 text-[12px] text-mute text-pretty">
                    <span className="text-fg">Paid per call.</span> {app.cost}{" "}
                    Give the read tools a daily Cap to bound what an agent can
                    spend.
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-row bg-ground px-5 py-2.5">
                  <span className="flex flex-col gap-1">
                    <span className="font-mono text-[9px] tracking-[0.12em] uppercase text-dim">
                      Apply to every tool
                    </span>
                    <span
                      className={cn(
                        "font-mono text-[9px] tracking-[0.06em] uppercase",
                        app.granted && unruled === app.tools.length
                          ? "text-hold"
                          : "text-ghost",
                      )}
                    >
                      {allDecision
                        ? `All ${app.tools.length} set alike`
                        : app.granted && unruled === app.tools.length
                          ? "No rules yet — every tool is refused until you choose"
                          : "Each tool decides on its own"}
                    </span>
                  </span>
                  <DecisionChips
                    omit={APP_OMITS}
                    selected={allDecision}
                    disabled={disabled}
                    subject={`every ${app.name} tool`}
                    onPick={(decision) =>
                      onApplyToAll(app.tools, decision, scope)
                    }
                    onClear={() => onClearAll(app.tools, scope)}
                  />
                </div>
                <ul className={app.granted ? "" : "opacity-65"}>
                  {app.tools.map((tool) => (
                    <ToolRow
                      key={tool}
                      tool={tool}
                      connection={scope}
                      document={document}
                      disabled={disabled}
                      alwaysAsks={alwaysAsk.has(tool)}
                      onDecision={onDecision}
                      onClear={onClear}
                      onDetail={onDetail}
                    />
                  ))}
                </ul>
              </details>
            );
          })}
        </div>
      )}

      {/* Hand-written wildcards still win or lose by precedence, and nothing else here says so. */}
      <details className="border-t border-line px-5 py-4 text-[13px] leading-6 text-mute">
        <summary className="cursor-pointer font-mono text-[9px] tracking-[0.14em] uppercase text-fg">
          Prefer to hand-write a rule? Wildcards still work.
        </summary>
        <p className="mt-3 max-w-[70ch] text-pretty">
          A single rule can govern every tool of an app with a{" "}
          <code className="bg-inset px-1 py-0.5 font-mono text-fg">*</code> in
          the tool pattern, for example{" "}
          <code className="bg-inset px-1 py-0.5 font-mono text-fg">
            {'{ "tool": "gmail_*", "decision": "allow" }'}
          </code>
          .
        </p>
        <p className="mt-2 max-w-[70ch] text-pretty">
          When several rules match one call, an exact-tool rule overrides any
          wildcard, and a more specific wildcard (
          <code className="bg-inset px-1 py-0.5 font-mono text-fg">
            gmail_send*
          </code>
          ) overrides a broader one (
          <code className="bg-inset px-1 py-0.5 font-mono text-fg">
            gmail_*
          </code>
          ).
        </p>
      </details>
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <span className="font-mono text-[9px] tracking-[0.12em] uppercase text-ghost">
          Visibility and permission are separate security gates
        </span>
        <span className="flex flex-wrap gap-4 font-mono text-[9px] tracking-[0.1em] uppercase">
          <span className="flex items-center gap-1.5 text-pass">
            <span className="size-1.5 bg-pass" />
            Allow
          </span>
          <span className="flex items-center gap-1.5 text-hold">
            <span className="size-1.5 bg-hold" />
            Ask / cap
          </span>
          <span className="flex items-center gap-1.5 text-stop">
            <span className="size-1.5 bg-stop" />
            Refuse
          </span>
        </span>
      </div>
    </section>
  );
}
