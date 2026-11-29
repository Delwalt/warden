"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  EmptyState,
  ErrorState,
  PageHeader,
  SectionRule,
  Skeleton,
  StatusPill,
} from "@/components/ui/console";
import type { AppView, ConnectionView } from "@/connections/runtime";
import { cn } from "@/lib/utils";
import { readDashboardData, writeDashboardData } from "../data-cache";
import { AddAppSheet } from "./add-app-sheet";
import { ConnectionDetail } from "./connection-detail";
import { connectionState } from "./connection-state";

interface Listing {
  connections: ConnectionView[];
  apps: AppView[];
}

const SIGN_IN: Record<ConnectionView["authentication"], string> = {
  oauth2: "OAUTH",
  bearer: "TOKEN",
  apiKey: "API KEY",
  none: "NO SIGN-IN",
};

interface Arrival {
  connection?: string;
  signedIn?: boolean;
  error?: string;
  held?: { id: string; account: string; previous: string | null };
}

function useArrival(): Arrival {
  const params = useSearchParams();
  const [arrival] = useState<Arrival>(() => {
    const held = params.get("held");
    return {
      connection: params.get("connection") ?? undefined,
      signedIn: params.get("signedIn") === "1",
      error: params.get("error") ?? undefined,
      ...(held
        ? {
            held: {
              id: held,
              account: params.get("account") ?? "another account",
              previous: params.get("previous"),
            },
          }
        : {}),
    };
  });
  return arrival;
}

export function ConnectionsConsole() {
  const router = useRouter();
  const arrival = useArrival();
  const cached = readDashboardData<Listing>("connections:list");
  const [listing, setListing] = useState<Listing | null>(cached ?? null);
  const [loading, setLoading] = useState(!cached);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(
    arrival.connection ?? null,
  );
  const [adding, setAdding] = useState<{ app?: string } | null>(null);
  const [notice, setNotice] = useState<{
    tone: "pass" | "stop";
    text: string;
  } | null>(
    arrival.error
      ? { tone: "stop", text: arrival.error }
      : arrival.signedIn
        ? { tone: "pass", text: "Signed in." }
        : null,
  );
  const [held, setHeld] = useState(arrival.held ?? null);

  const load = useCallback(async (): Promise<Listing> => {
    const response = await fetch("/api/connections", { cache: "no-store" });
    if (!response.ok) throw new Error();
    const body = (await response.json()) as Listing;
    setListing(body);
    writeDashboardData("connections:list", body);
    setLoadFailed(false);
    return body;
  }, []);

  const reload = useCallback(() => {
    if (!readDashboardData("connections:list")) setLoading(true);
    void load()
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [load]);

  useEffect(reload, [reload]);

  // Cleared so a refresh does not repeat the sign-in's answer.
  useEffect(() => {
    if (arrival.connection || arrival.error || arrival.signedIn || arrival.held)
      router.replace("/dashboard/apps", { scroll: false });
  }, [arrival, router]);

  const connections = listing?.connections ?? [];
  const apps = listing?.apps ?? [];
  const appName = (id: string) => apps.find((app) => app.id === id)?.name ?? id;
  const ordered = [...connections].sort(
    (left, right) =>
      appName(left.appId).localeCompare(appName(right.appId)) ||
      Number(right.isFirst) - Number(left.isFirst) ||
      left.name.localeCompare(right.name),
  );
  const current =
    ordered.find((connection) => connection.slug === selected) ??
    ordered[0] ??
    null;
  const ready = connections.filter(
    (connection) => connectionState(connection).tone === "pass",
  ).length;
  const stale = connections.filter(
    (connection) => connectionState(connection).tone === "hold",
  ).length;

  async function answerHeld(replace: boolean): Promise<void> {
    if (!held || !current) return;
    const slug = arrival.connection ?? current.slug;
    const response = await fetch(`/api/connections/${slug}/held/${held.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replace }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    setHeld(null);
    setNotice(
      response.ok
        ? {
            tone: "pass",
            text: replace
              ? `Now signed in as ${held.account}.`
              : `Kept ${held.previous ?? "the previous account"}. The other sign-in was discarded.`,
          }
        : { tone: "stop", text: body.error ?? "That did not work." },
    );
    await load().catch(() => setLoadFailed(true));
  }

  return (
    <>
      <PageHeader
        eyebrow="Warden · connections"
        title="Apps"
        blurb="Every account Warden holds a credential for. Adding one gives no agent anything — choose that on the agent’s page."
        aside={
          <span className="flex flex-wrap items-center gap-2">
            {stale > 0 ? (
              <StatusPill tone="hold" solid>
                {stale} need{stale === 1 ? "s" : ""} reconnect
              </StatusPill>
            ) : null}
            {connections.length ? (
              <StatusPill tone={ready ? "pass" : "mute"}>
                {ready} of {connections.length} ready
              </StatusPill>
            ) : null}
            <Button onClick={() => setAdding({})}>
              <Plus size={13} aria-hidden /> Add app
            </Button>
          </span>
        }
      />

      {held && current ? (
        <div
          role="alert"
          className="-mx-5 mb-6 border-y border-hold/40 bg-hold/10 px-5 py-4"
        >
          <p className="text-[14px] text-fg text-pretty">
            This signed in as <strong>{held.account}</strong>
            {held.previous ? (
              <>
                , not <strong>{held.previous}</strong>
              </>
            ) : null}
            .
          </p>
          <p className="mt-1 max-w-[64ch] text-[13px] text-mute text-pretty">
            Agents with access to {current.name} will act on this account, under
            the rules written for it. Anything waiting on the previous account
            is refused.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void answerHeld(true)}>
              Use {held.account}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void answerHeld(false)}
            >
              Keep {held.previous ?? "the previous account"}
            </Button>
          </div>
        </div>
      ) : notice ? (
        <div
          role={notice.tone === "stop" ? "alert" : "status"}
          className={cn(
            "-mx-5 mb-6 flex items-center justify-between gap-4 border-y px-5 py-3",
            notice.tone === "stop"
              ? "border-stop/40 bg-stop/10"
              : "border-pass/30 bg-pass/10",
          )}
        >
          <p
            className={cn(
              "text-[13px]",
              notice.tone === "stop" ? "text-stop" : "text-pass",
            )}
          >
            {notice.text}
          </p>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="cursor-pointer font-mono text-[9px] tracking-[0.14em] text-mute uppercase hover:text-fg"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {loading ? (
        <div className="grid gap-3">
          <Skeleton className="h-16" count={4} />
        </div>
      ) : loadFailed && !listing ? (
        <ErrorState
          title="Could not load your apps."
          detail="Warden did not answer. Nothing was changed."
          onRetry={reload}
        />
      ) : connections.length === 0 ? (
        <div className="flex flex-col items-start gap-4">
          <EmptyState title="Nothing is connected yet.">
            Add an app to give Warden an account it can act through — then
            choose, per agent, what it may do there.
          </EmptyState>
          <Button onClick={() => setAdding({})}>
            <Plus size={13} aria-hidden /> Add your first app
          </Button>
        </div>
      ) : (
        <div className="-mx-5 grid border-t border-line xl:-mb-16 xl:flex-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          <div className="min-w-0 border-b border-line xl:border-r xl:border-b-0">
            <div className="xl:sticky xl:top-0 xl:max-h-screen xl:overflow-y-auto">
              <SectionRule
                label="Connections"
                meta={`${connections.length} · ${apps.length} APPS AVAILABLE`}
              />
              {ordered.map((connection, index) => {
                const active = current?.slug === connection.slug;
                const state = connectionState(connection);
                const firstOfApp =
                  index === 0 || ordered[index - 1]!.appId !== connection.appId;
                return (
                  <button
                    key={connection.slug}
                    type="button"
                    onClick={() => setSelected(connection.slug)}
                    className={cn(
                      "grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-line py-3.5 pr-5 text-left",
                      active
                        ? "border-l-2 border-l-accent bg-hover pl-[18px]"
                        : "pl-5 hover:bg-hover",
                      !firstOfApp && "border-t-0",
                    )}
                  >
                    <span className="flex min-w-0 flex-col gap-1">
                      <span
                        className={cn(
                          "truncate text-[15px] tracking-[-0.015em]",
                          state.tone === "mute" ? "text-mute" : "text-fg",
                        )}
                      >
                        {connection.name}
                      </span>
                      <span className="truncate font-mono text-[9.5px] tracking-[0.04em] text-faint">
                        {connection.appName.toUpperCase()} ·{" "}
                        {SIGN_IN[connection.authentication]}
                        {connection.account ? ` · ${connection.account}` : ""}
                      </span>
                    </span>
                    <StatusPill tone={state.tone}>{state.label}</StatusPill>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setAdding({})}
                className="flex w-full cursor-pointer items-center gap-2 px-5 py-4 font-mono text-[9px] tracking-[0.14em] text-mute uppercase hover:bg-hover hover:text-fg"
              >
                <Plus size={12} aria-hidden /> Add another app or account
              </button>
            </div>
          </div>

          {current ? (
            <ConnectionDetail
              key={current.slug}
              connection={current}
              app={apps.find((app) => app.id === current.appId) ?? null}
              onChanged={async (message) => {
                if (message) setNotice({ tone: "pass", text: message });
                await load().catch(() => setLoadFailed(true));
              }}
              onRemoved={async (message) => {
                setNotice({ tone: "pass", text: message });
                setSelected(null);
                await load().catch(() => setLoadFailed(true));
              }}
              onAddAnother={() => setAdding({ app: current.appId })}
            />
          ) : null}
        </div>
      )}

      {adding && listing ? (
        <AddAppSheet
          apps={apps}
          connections={connections}
          initialApp={adding.app}
          onClose={() => setAdding(null)}
          onAppsChanged={() => void load().catch(() => setLoadFailed(true))}
          onAdded={async (connection) => {
            setAdding(null);
            setSelected(connection.slug);
            setNotice({
              tone: "pass",
              text: `Added ${connection.name}. Grant it to an agent on the Agents page to let the agent use it.`,
            });
            await load().catch(() => setLoadFailed(true));
          }}
        />
      ) : null}
    </>
  );
}
