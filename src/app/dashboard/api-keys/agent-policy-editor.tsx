"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/console";
import { cn } from "@/lib/utils";
import { parsePolicyDocument, type PolicyDocument } from "@/policy/document";
import {
  removeAppRules,
  removeToolRule,
  setAppDecision,
  setToolDecision,
  setToolDetail,
  sortForPolicy,
  type RuleDecision,
} from "@/policy/rule-builder";
import {
  RuleBuilderPanel,
  type RuleBuilderApp,
} from "../policies/rule-builder-panel";
import { readDashboardData, writeDashboardData } from "../data-cache";

type Segment = {
  value: string;
  kind: "key" | "string" | "number" | "keyword" | "punctuation" | "plain";
};

const TOKEN =
  /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\btrue\b|\bfalse\b|\bnull\b|[{}[\],:]/g;

const SEGMENT_CLASS: Record<Segment["kind"], string> = {
  key: "text-[#7dd3fc]",
  string: "text-pass",
  number: "text-hold",
  keyword: "text-[#c4b5fd]",
  punctuation: "text-mute",
  plain: "text-fg",
};

function highlight(source: string): Segment[] {
  const segments: Segment[] = [];
  let last = 0;
  for (let match; (match = TOKEN.exec(source));) {
    if (match.index > last) {
      segments.push({ value: source.slice(last, match.index), kind: "plain" });
    }
    const value = match[0];
    let kind: Segment["kind"];
    if (value.startsWith('"')) {
      kind = /^\s*:/.test(source.slice(match.index + value.length))
        ? "key"
        : "string";
    } else if (/^-?\d/.test(value)) kind = "number";
    else if (value === "true" || value === "false" || value === "null")
      kind = "keyword";
    else kind = "punctuation";
    segments.push({ value, kind });
    last = match.index + value.length;
  }
  if (last < source.length) {
    segments.push({ value: source.slice(last), kind: "plain" });
  }
  return segments;
}

function pretty(document: PolicyDocument): string {
  return JSON.stringify(document, null, 2);
}

function grantedIds(apps: RuleBuilderApp[]): string[] {
  return apps
    .filter((app) => app.granted)
    .map((app) => app.id)
    .sort();
}

export function AgentPolicyEditor({
  agentId,
  document,
  onSaved,
}: {
  agentId: number;
  document: PolicyDocument;
  onSaved: (document: PolicyDocument) => void;
}) {
  const [source, setSource] = useState(() => pretty(document));
  const [savedSource, setSavedSource] = useState(() => pretty(document));
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const cacheKey = useMemo(() => `agent-grants:${agentId}`, [agentId]);
  const cachedApps = readDashboardData<RuleBuilderApp[]>(cacheKey);
  const [connectedApps, setConnectedApps] = useState<RuleBuilderApp[]>(
    sortForPolicy(cachedApps ?? []),
  );
  const [savedAppIds, setSavedAppIds] = useState<string[]>(
    grantedIds(cachedApps ?? []),
  );
  // Saving grants from an unloaded list would assert a set nobody saw; an empty
  // one revokes every app.
  const [appsLoaded, setAppsLoaded] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const text = pretty(document);
    setSource(text);
    setSavedSource(text);
    setSaveError(null);
    setShowSource(false);
  }, [agentId, document]);

  useEffect(() => {
    let active = true;
    setAppsLoaded(false);
    void fetch(`/api/api-keys/${agentId}/grants`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("load failed");
        return (await response.json()) as {
          connections: (Omit<RuleBuilderApp, "id"> & { slug: string })[];
        };
      })
      .then((body) => {
        if (!active) return;
        const rows: RuleBuilderApp[] = body.connections.map(
          ({ slug, ...connection }) => ({ ...connection, id: slug }),
        );
        setConnectedApps(sortForPolicy(rows));
        writeDashboardData(cacheKey, rows);
        setSavedAppIds(grantedIds(rows));
        setAppsLoaded(true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [agentId, cacheKey]);

  const validation = useMemo(() => parsePolicyDocument(source), [source]);
  const invalidMessage = validation.ok ? null : validation.error;
  const currentAppIds = grantedIds(connectedApps);
  const grantsDirty = appsLoaded && currentAppIds.join() !== savedAppIds.join();
  const dirty = source !== savedSource || grantsDirty;

  function applyDocument(next: PolicyDocument): void {
    setSource(pretty(next));
    setSaved(false);
    setSaveError(null);
  }

  async function save(): Promise<void> {
    if (invalidMessage || !validation.ok) return;
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const response = await fetch("/api/policies", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          agentId,
          source,
          ...(appsLoaded ? { connections: currentAppIds } : {}),
        }),
      });
      const body = (await response.json()) as {
        document?: PolicyDocument;
        error?: string;
      };
      if (!response.ok || !body.document) {
        setSaveError(body.error ?? "The policy could not be saved.");
        return;
      }
      const text = pretty(body.document);
      setSource(text);
      setSavedSource(text);
      if (appsLoaded) {
        setSavedAppIds(currentAppIds);
        writeDashboardData(cacheKey, connectedApps);
      }
      setSaved(true);
      onSaved(body.document);
    } catch {
      setSaveError("The policy could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <RuleBuilderPanel
        document={validation.ok ? validation.document : null}
        apps={connectedApps}
        onToggleGrant={(appId) => {
          setConnectedApps((current) =>
            current.map((app) =>
              app.id === appId ? { ...app, granted: !app.granted } : app,
            ),
          );
          setSaved(false);
          setSaveError(null);
        }}
        onApplyToAll={(tools, decision, connection) => {
          if (validation.ok)
            applyDocument(
              setAppDecision(validation.document, tools, decision, connection),
            );
        }}
        onClearAll={(tools, connection) => {
          if (validation.ok)
            applyDocument(
              removeAppRules(validation.document, tools, connection),
            );
        }}
        onDecision={(tool, decision: RuleDecision, connection) => {
          if (validation.ok)
            applyDocument(
              setToolDecision(validation.document, tool, decision, connection),
            );
        }}
        onClear={(tool, connection) => {
          if (validation.ok)
            applyDocument(
              removeToolRule(validation.document, tool, connection),
            );
        }}
        onDetail={(tool, detail, connection) => {
          if (validation.ok)
            applyDocument(
              setToolDetail(validation.document, tool, detail, connection),
            );
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-4 border-y border-line px-5 py-3">
        <button
          type="button"
          onClick={() => setShowSource((open) => !open)}
          className="cursor-pointer border-b border-edge font-mono text-[9px] tracking-[0.14em] uppercase text-fg hover:border-fg"
        >
          {showSource ? "Hide rule text" : "View as rule text →"}
        </button>
        <span className="font-mono text-[9px] tracking-[0.12em] uppercase text-ghost">
          Deny by default
        </span>
      </div>

      {showSource ? (
        <div className="relative border-b border-line bg-inset">
          <label htmlFor="policy-source" className="sr-only">
            Policy JSON
          </label>
          <pre
            ref={preRef}
            aria-hidden="true"
            className="pointer-events-none m-0 min-h-[22rem] overflow-hidden p-5 font-mono text-[12px] leading-[1.7] break-words whitespace-pre-wrap"
          >
            {highlight(source).map((segment, index) => (
              <span
                key={index}
                data-token={segment.kind}
                className={SEGMENT_CLASS[segment.kind]}
              >
                {segment.value}
              </span>
            ))}
            {"\n"}
          </pre>
          <textarea
            id="policy-source"
            data-testid="policy-source"
            spellCheck={false}
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
              setSaved(false);
              setSaveError(null);
            }}
            onScroll={(event) => {
              if (preRef.current)
                preRef.current.scrollTop = event.currentTarget.scrollTop;
            }}
            aria-invalid={invalidMessage !== null}
            aria-describedby={invalidMessage ? "policy-error" : undefined}
            className={cn(
              controlClass,
              "absolute inset-0 size-full resize-none overflow-auto border-0 bg-transparent p-5 font-mono text-[12px] leading-[1.7] break-words whitespace-pre-wrap text-transparent caret-fg",
            )}
          />
        </div>
      ) : null}

      <div
        className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
        aria-live="polite"
      >
        <span className="min-h-5">
          {invalidMessage ? (
            <span
              id="policy-error"
              role="alert"
              className="font-mono text-[10px] tracking-[0.1em] uppercase text-stop"
            >
              {invalidMessage}
            </span>
          ) : saveError ? (
            <span
              role="alert"
              className="font-mono text-[10px] tracking-[0.1em] uppercase text-stop"
            >
              {saveError}
            </span>
          ) : saved ? (
            <span className="font-mono text-[10px] tracking-[0.1em] uppercase text-pass">
              Saved · the agent&rsquo;s next call obeys it
            </span>
          ) : dirty ? (
            <span className="font-mono text-[10px] tracking-[0.1em] uppercase text-hold">
              Unsaved changes
            </span>
          ) : null}
        </span>
        <Button
          onClick={() => void save()}
          disabled={saving || invalidMessage !== null || !dirty}
        >
          {saving ? "Saving…" : "Save policy"}
        </Button>
      </div>
    </div>
  );
}
