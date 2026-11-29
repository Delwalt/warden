"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
} from "@/components/ui/console";
import type { PolicyDocument } from "@/policy/document";
import { cn } from "@/lib/utils";
import { ConnectAgentPanel } from "../connect-agent-panel";
import { McpConfigTabs } from "../mcp-config-tabs";
import { AgentPolicyEditor } from "./agent-policy-editor";
import { IssueAgentModal } from "./issue-agent-modal";
import { readDashboardData, writeDashboardData } from "../data-cache";

interface ApiKeySummary {
  id: number;
  name: string;
  createdAt: string;
  keyHint: string | null;
}

interface CreatedApiKey extends ApiKeySummary {
  plaintext: string;
}

const EMPTY_POLICY: PolicyDocument = { rules: [] };

const issued = new Intl.DateTimeFormat("en", {
  day: "2-digit",
  month: "short",
  year: "numeric",
});

export function ApiKeyManager() {
  const cachedKeys = readDashboardData<ApiKeySummary[]>("agents:keys");
  const cachedPolicies =
    readDashboardData<Record<number, PolicyDocument>>("agents:policies");
  const [keys, setKeys] = useState<ApiKeySummary[]>(cachedKeys ?? []);
  const [policies, setPolicies] = useState<Record<number, PolicyDocument>>(
    cachedPolicies ?? {},
  );
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(!cachedKeys);
  const [busy, setBusy] = useState(false);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const loadKeys = useCallback(async (): Promise<void> => {
    const response = await fetch("/api/api-keys", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load agents.");
    const body = (await response.json()) as { keys: ApiKeySummary[] };
    setKeys(body.keys);
    writeDashboardData("agents:keys", body.keys);
    setSelectedId((current) => current ?? body.keys[0]?.id ?? null);
  }, []);

  const loadPolicies = useCallback(async (): Promise<void> => {
    const response = await fetch("/api/policies", { cache: "no-store" });
    if (!response.ok) return;
    const body = (await response.json()) as {
      agents: { id: number; document: PolicyDocument }[];
    };
    const next = Object.fromEntries(body.agents.map((a) => [a.id, a.document]));
    setPolicies(next);
    writeDashboardData("agents:policies", next);
  }, []);

  const load = useCallback(() => {
    if (!readDashboardData("agents:keys")) setLoading(true);
    setLoadFailed(false);
    void loadKeys()
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));

    void loadPolicies().catch(() => {});
  }, [loadKeys, loadPolicies]);

  useEffect(load, [load]);

  async function create(name: string): Promise<void> {
    setBusy(true);
    setError(null);
    setCreated(null);
    try {
      const response = await fetch("/api/api-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = (await response.json()) as
        | { key: CreatedApiKey }
        | { error: string };
      if (!response.ok || !("key" in body)) {
        throw new Error(
          "error" in body ? body.error : "Could not issue the key.",
        );
      }
      setCreated(body.key);
      setSelectedId(body.key.id);
      setIssuing(false);
      await loadKeys();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not issue the key.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: number): Promise<void> {
    if (!window.confirm("Delete this key? Its agent stops immediately."))
      return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/api-keys/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error("Could not delete the key.");
      setKeys((current) => {
        const next = current.filter((key) => key.id !== id);
        writeDashboardData("agents:keys", next);
        return next;
      });
      setSelectedId((current) => (current === id ? null : current));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not delete the key.",
      );
    } finally {
      setBusy(false);
    }
  }

  const current = keys.find((key) => key.id === selectedId) ?? keys[0] ?? null;
  const rules = current ? (policies[current.id]?.rules.length ?? 0) : 0;

  return (
    <>
      <PageHeader
        eyebrow="Warden · agent access"
        title="Agents"
        blurb="Issue an identity, choose the apps it can see, then decide what each tool may do."
        aside={
          <Button
            onClick={() => {
              setError(null);
              setIssuing(true);
            }}
          >
            + New agent
          </Button>
        }
      />

      {issuing ? (
        <IssueAgentModal
          busy={busy}
          error={error}
          onClose={() => setIssuing(false)}
          onIssue={create}
        />
      ) : null}

      {error ? (
        <div className="mt-6">
          <ErrorState title={error} onRetry={() => setError(null)} />
        </div>
      ) : null}

      {created ? (
        <section
          className="-mx-5 border-b border-line border-l-2 border-l-hold bg-hold/5 px-5 py-5"
          aria-live="polite"
        >
          <p className="font-mono text-[9px] tracking-[0.18em] uppercase text-hold">
            Shown once · then hashed
          </p>
          <h2 className="mt-2 text-[22px] font-medium tracking-[-0.03em] text-fg">
            Copy this key now
          </h2>
          <p className="mt-1.5 text-[13px] text-mute">
            It cannot be recovered once you leave this page.
          </p>
          <code className="mt-3 block overflow-x-auto border-l-2 border-l-hold bg-inset p-3.5 font-mono text-[14px] tracking-[0.04em] text-fg">
            {created.plaintext}
          </code>
          <div className="mt-5 max-w-3xl">
            <p className="mb-2 font-mono text-[9px] tracking-[0.18em] uppercase text-hold">
              Ready-to-paste MCP config
            </p>
            <McpConfigTabs
              mcpUrl={`${origin}/mcp`}
              agentKey={created.plaintext}
              idPrefix="created-key"
            />
          </div>
        </section>
      ) : null}

      {loading ? (
        <div className="mt-6 grid gap-3">
          <Skeleton className="h-16" count={3} />
        </div>
      ) : loadFailed ? (
        <div className="mt-6">
          <ErrorState
            title="Could not load agents."
            detail="The console could not reach this instance."
            onRetry={load}
          />
        </div>
      ) : keys.length === 0 ? (
        <div className="mt-6">
          <EmptyState title="No agent has a key yet.">
            An agent with no key reaches nothing. Issue one, grant it an app,
            then write it a rule.
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="-mx-5 flex flex-wrap items-stretch border-y border-line">
            <span className="flex items-center border-r border-line px-4 font-mono text-[9px] tracking-[0.2em] uppercase text-faint">
              Viewing
            </span>
            {keys.map((key, index) => {
              const active = current?.id === key.id;
              return (
                <button
                  key={key.id}
                  type="button"
                  onClick={() => setSelectedId(key.id)}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 border-r border-line px-5 py-3.5",
                    active ? "bg-fg" : "hover:bg-hover",
                  )}
                >
                  <span
                    className={cn(
                      "font-mono text-[9px]",
                      active ? "text-ground/55" : "text-ghost",
                    )}
                  >
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span
                    className={cn(
                      "text-[14px] tracking-[-0.01em]",
                      active ? "text-ground" : "text-dim",
                    )}
                  >
                    {key.name}
                  </span>
                </button>
              );
            })}
          </div>

          {current ? (
            <div className="-mx-5 grid xl:-mb-16 xl:flex-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
              <div className="min-w-0 border-b border-line xl:border-r xl:border-b-0">
                <div className="border-b border-line px-5 py-6">
                  <p className="font-mono text-[9px] tracking-[0.2em] uppercase text-faint">
                    Agent{" "}
                    {String(
                      keys.findIndex((key) => key.id === current.id) + 1,
                    ).padStart(3, "0")}
                  </p>
                  <h2 className="mt-2.5 text-[30px] leading-none font-medium tracking-[-0.04em] text-fg">
                    {current.name}
                  </h2>
                </div>

                <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] border-b border-line">
                  {[
                    {
                      k: "Issued",
                      v: issued.format(new Date(current.createdAt)),
                    },
                    { k: "Rules", v: rules === 0 ? "None yet" : String(rules) },
                    {
                      k: "Status",
                      v: rules === 0 ? "Issued, inert" : "Active",
                    },
                  ].map((fact) => (
                    <div
                      key={fact.k}
                      className="min-w-0 border-r border-row px-5 py-3.5"
                    >
                      <div className="font-mono text-[8.5px] tracking-[0.18em] uppercase text-faint">
                        {fact.k}
                      </div>
                      <div className="mt-1.5 text-[14px] tracking-[-0.01em] text-fg">
                        {fact.v}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="border-b border-line px-5 py-5">
                  <p className="font-mono text-[8.5px] tracking-[0.18em] uppercase text-faint">
                    API key · shown once at issue, then hashed
                  </p>
                  {/* Six of forty-three characters is worth nothing to an attacker. */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-4 border-l-2 border-l-accent bg-inset px-3.5 py-3">
                    <code className="font-mono text-[14px] tracking-[0.04em] text-fg">
                      {current.keyHint ?? "wdn_·····"}
                    </code>
                    <span className="font-mono text-[9px] tracking-[0.1em] uppercase text-faint">
                      {current.keyHint
                        ? "Recognition fragment only"
                        : "Issued before Warden kept hints"}
                    </span>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button
                      variant="deny"
                      size="sm"
                      disabled={busy}
                      onClick={() => void remove(current.id)}
                    >
                      Delete key
                    </Button>
                  </div>
                </div>
                <ConnectAgentPanel />
              </div>

              <div className="min-w-0">
                <div className="border-b border-line px-5 py-4">
                  <p className="font-mono text-[9px] tracking-[0.18em] uppercase text-faint">
                    Reach &amp; grants
                  </p>
                  <p className="mt-1.5 max-w-xl text-[12.5px] leading-5 text-mute">
                    Each row is one connection — one account of an app. The
                    switch lets this agent use it; expand it to decide what each
                    tool may do.
                  </p>
                </div>
                <AgentPolicyEditor
                  key={current.id}
                  agentId={current.id}
                  document={policies[current.id] ?? EMPTY_POLICY}
                  onSaved={(document) =>
                    setPolicies((existing) => {
                      const next = { ...existing, [current.id]: document };
                      writeDashboardData("agents:policies", next);
                      return next;
                    })
                  }
                />
              </div>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
