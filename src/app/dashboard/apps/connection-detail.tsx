"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import { Button, ButtonLink } from "@/components/ui/button";
import { SectionRule, StatusPill, fieldClass } from "@/components/ui/console";
import type { AppView, ConnectionView } from "@/connections/runtime";
import { cn } from "@/lib/utils";
import { connectionState } from "./connection-state";
import { TokenHelp } from "./token-help";

async function send(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed =
    response.status === 204
      ? {}
      : ((await response.json().catch(() => ({}))) as Record<string, unknown>);
  return { ok: response.ok, status: response.status, body: parsed };
}

function Rename({
  connection,
  onDone,
}: {
  connection: ConnectionView;
  onDone: (message?: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(connection.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!editing)
    return (
      <h2 className="flex items-center gap-2 text-[26px] font-medium tracking-[-0.03em] text-fg">
        <span className="truncate">{connection.name}</span>
        <button
          type="button"
          onClick={() => setEditing(true)}
          aria-label={`Rename ${connection.name}`}
          className="cursor-pointer p-1 text-faint hover:text-fg"
        >
          <Pencil size={14} />
        </button>
      </h2>
    );

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        const result = await send(
          `/api/connections/${connection.slug}`,
          "PATCH",
          {
            name,
          },
        );
        setBusy(false);
        if (!result.ok) {
          setError(String(result.body.error ?? "Not renamed."));
          return;
        }
        setEditing(false);
        await onDone(`Renamed to ${name.trim()}.`);
      }}
    >
      <div className="flex gap-2">
        <input
          autoFocus
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-label="Connection name"
          className={cn(fieldClass, "text-[16px]")}
        />
        <Button type="submit" size="sm" disabled={busy || !name.trim()}>
          Save
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setEditing(false);
            setName(connection.name);
            setError(null);
          }}
        >
          Cancel
        </Button>
      </div>
      <p className="text-[12px] text-faint">
        Only the name changes. The ID, {connection.slug}, stays: agents and
        rules use it.
      </p>
      {error ? <p className="text-[12px] text-stop">{error}</p> : null}
    </form>
  );
}

function ReplaceToken({
  connection,
  help,
  onDone,
  onCancel,
}: {
  connection: ConnectionView;
  help: AppView["tokenHelp"];
  onDone: (message?: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [different, setDifferent] = useState<{
    account: string;
    previous: string | null;
  } | null>(null);

  async function save(acceptDifferentAccount: boolean) {
    setBusy(true);
    setError(null);
    const result = await send(
      `/api/connections/${connection.slug}/credential`,
      "PUT",
      { token, acceptDifferentAccount },
    );
    setBusy(false);
    if (result.status === 409 && result.body.status === "different-account") {
      setDifferent({
        account: String(result.body.account),
        previous: (result.body.previous as string | null) ?? null,
      });
      return;
    }
    if (!result.ok) {
      setError(String(result.body.error ?? "The token was not saved."));
      return;
    }
    setToken("");
    await onDone("New token saved.");
  }

  if (different)
    return (
      <div
        role="alert"
        className="border-l-2 border-l-hold bg-hold/10 px-4 py-3"
      >
        <p className="text-[13px] text-fg text-pretty">
          This token signs in as <strong>{different.account}</strong>
          {different.previous ? (
            <>
              , not <strong>{different.previous}</strong>
            </>
          ) : null}
          . Agents with access to {connection.name} will act on this account,
          and anything waiting on the previous one is refused.
        </p>
        <div className="mt-3 flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => void save(true)}>
            Use {different.account}
          </Button>
          <Button size="sm" variant="outline" onClick={onCancel}>
            Keep {different.previous ?? "the previous account"}
          </Button>
        </div>
      </div>
    );

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save(false);
      }}
    >
      <div className="flex gap-2">
        <input
          autoFocus
          type="password"
          autoComplete="off"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          placeholder="Paste the new token"
          aria-label="New token"
          className={cn(fieldClass, "min-w-0 flex-1")}
        />
        <Button type="submit" size="sm" disabled={busy || !token.trim()}>
          {busy ? "Checking…" : "Save token"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <TokenHelp help={help} />
      {error ? <p className="text-[12px] text-stop">{error}</p> : null}
    </form>
  );
}

function Settings({
  connection,
  onDone,
}: {
  connection: ConnectionView;
  onDone: (message?: string) => Promise<void>;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      connection.settings.map((field) => [field.name, field.value]),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = connection.settings.some(
    (field) => values[field.name] !== field.value,
  );

  return (
    <form
      className="flex flex-col gap-4 border-b border-line px-5 py-5"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        const result = await send(
          `/api/connections/${connection.slug}`,
          "PATCH",
          { settings: values },
        );
        setBusy(false);
        if (!result.ok) {
          setError(String(result.body.error ?? "Not saved."));
          return;
        }
        await onDone("Settings saved. The next call uses them.");
      }}
    >
      {connection.settings.map((field) => (
        <label key={field.name}>
          <span className="mb-1.5 block font-mono text-[9px] tracking-[0.14em] text-dim uppercase">
            {field.label}
          </span>
          <input
            value={values[field.name] ?? ""}
            spellCheck={false}
            onChange={(event) =>
              setValues((current) => ({
                ...current,
                [field.name]: event.target.value,
              }))
            }
            className={cn(fieldClass, "font-mono text-[13px]")}
          />
          {field.help ? (
            <p className="mt-1.5 text-[12px] text-faint">{field.help}</p>
          ) : null}
        </label>
      ))}
      {error ? <p className="text-[12px] text-stop">{error}</p> : null}
      {dirty ? (
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={busy}>
            Save settings
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              setValues(
                Object.fromEntries(
                  connection.settings.map((field) => [field.name, field.value]),
                ),
              )
            }
          >
            Undo
          </Button>
        </div>
      ) : null}
    </form>
  );
}

function OAuthClient({
  app,
  onDone,
}: {
  app: AppView;
  onDone: (message?: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="border-b border-line px-5 py-4">
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="cursor-pointer font-mono text-[9px] tracking-[0.14em] text-mute uppercase underline underline-offset-4 hover:text-fg"
        >
          Replace the {app.name} OAuth client
        </button>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const result = await send(`/api/apps/${app.id}`, "PUT", {
              clientId,
              clientSecret,
            });
            if (!result.ok) {
              setError(String(result.body.error ?? "Not saved."));
              return;
            }
            setOpen(false);
            setClientId("");
            setClientSecret("");
            await onDone(`${app.name} OAuth client replaced.`);
          }}
        >
          <p className="text-[12.5px] text-mute">
            Shared by every {app.name} connection. Accounts already signed in
            keep working until their next reconnect.
          </p>
          <input
            required
            autoComplete="off"
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            placeholder="Client ID"
            aria-label="Client ID"
            className={fieldClass}
          />
          <input
            required
            type="password"
            autoComplete="off"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
            placeholder="Client secret"
            aria-label="Client secret"
            className={fieldClass}
          />
          {error ? <p className="text-[12px] text-stop">{error}</p> : null}
          <div className="flex gap-2">
            <Button type="submit" size="sm">
              Save client
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export function ConnectionDetail({
  connection,
  app,
  onChanged,
  onRemoved,
  onAddAnother,
}: {
  connection: ConnectionView;
  app: AppView | null;
  onChanged: (message?: string) => Promise<void>;
  onRemoved: (message: string) => Promise<void>;
  onAddAnother: () => void;
}) {
  const [replacing, setReplacing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const state = connectionState(connection);
  const tokenApp =
    connection.authentication === "bearer" ||
    connection.authentication === "apiKey";
  const tools = app?.tools ?? [];

  async function remove() {
    setRemoving(true);
    setRemoveError(null);
    const result = await send(`/api/connections/${connection.slug}`, "DELETE");
    setRemoving(false);
    if (!result.ok) {
      setRemoveError(String(result.body.error ?? "Not removed."));
      return;
    }
    await onRemoved(`Removed ${connection.name}.`);
  }

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line px-5 py-5">
        <div className="min-w-0 flex-1">
          <Rename connection={connection} onDone={onChanged} />
          <p className="mt-1.5 font-mono text-[10px] tracking-[0.06em] text-faint">
            {connection.appName.toUpperCase()} · ID {connection.slug} ·{" "}
            {connection.tools.length} TOOLS
          </p>
        </div>
        <StatusPill tone={state.tone} solid={state.tone === "pass"}>
          {state.tone === "pass" ? "✓ " : state.tone === "hold" ? "! " : ""}
          {state.label}
        </StatusPill>
      </div>

      {connection.reconnectReason ? (
        <div className="border-b border-line bg-hold/10 px-5 py-3">
          <p className="font-mono text-[9.5px] tracking-[0.1em] text-hold uppercase">
            Reconnect required · calls are failing now
          </p>
          <p className="mt-1.5 max-w-[56ch] text-[13px] text-mute text-pretty">
            {connection.reconnectReason}
          </p>
        </div>
      ) : (
        <p className="flex items-center gap-2.5 border-b border-line bg-inset px-5 py-3">
          <span
            className={cn(
              "size-1.5 shrink-0",
              state.tone === "mute" ? "bg-mute" : "bg-pass",
            )}
          />
          <span className="font-mono text-[9.5px] tracking-[0.1em] text-dim uppercase">
            {connection.status === "not-required"
              ? "Needs no credential · its tools are ready to grant"
              : connection.status === "disconnected"
                ? "Not signed in · its tools are not offered to any agent"
                : connection.account
                  ? `Signed in as ${connection.account} · credential sealed in the vault`
                  : "Signed in · credential sealed in the vault"}
          </span>
        </p>
      )}

      <div className="flex flex-col gap-3 border-b border-line px-5 py-4">
        {replacing ? (
          <ReplaceToken
            connection={connection}
            help={app?.tokenHelp ?? null}
            onCancel={() => setReplacing(false)}
            onDone={async (message) => {
              setReplacing(false);
              await onChanged(message);
            }}
          />
        ) : confirmRemove ? (
          <div
            role="alert"
            className="border-l-2 border-l-stop bg-stop/10 px-4 py-3"
          >
            <p className="text-[13.5px] text-fg">Remove {connection.name}?</p>
            <p className="mt-1 max-w-[56ch] text-[12.5px] text-mute text-pretty">
              Every agent loses it, the rules written for it are deleted, and
              requests waiting on it are refused. Past approvals and the audit
              log keep its name. To fix a sign-in instead, reconnect.
            </p>
            {removeError ? (
              <p className="mt-2 text-[12px] text-stop">{removeError}</p>
            ) : null}
            <div className="mt-3 flex gap-2">
              <Button
                size="sm"
                variant="deny"
                disabled={removing}
                onClick={() => void remove()}
              >
                {removing ? "Removing…" : `Remove ${connection.name}`}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setConfirmRemove(false)}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {connection.authentication === "oauth2" ? (
              <ButtonLink
                href={`/api/connections/${connection.slug}/reconnect`}
                size="sm"
                variant={
                  connection.reconnectReason ||
                  connection.status === "disconnected"
                    ? "default"
                    : "outline"
                }
              >
                {connection.status === "disconnected" ? "Sign in" : "Reconnect"}
              </ButtonLink>
            ) : null}
            {tokenApp ? (
              <Button
                size="sm"
                variant={
                  connection.status === "disconnected" ? "default" : "outline"
                }
                onClick={() => setReplacing(true)}
              >
                {connection.status === "disconnected"
                  ? "Add token"
                  : "Replace token"}
              </Button>
            ) : null}
            {app?.canHaveMore ? (
              <Button size="sm" variant="ghost" onClick={onAddAnother}>
                Add another {connection.appName}
              </Button>
            ) : null}
            <span className="flex-1" />
            <Button
              size="sm"
              variant="deny"
              onClick={() => setConfirmRemove(true)}
            >
              Remove
            </Button>
          </div>
        )}
      </div>

      {connection.settings.length ? (
        <>
          <SectionRule label="Settings" tone="outline" />
          <Settings connection={connection} onDone={onChanged} />
        </>
      ) : null}

      {app && app.authentication === "oauth2" ? (
        <OAuthClient app={app} onDone={onChanged} />
      ) : null}

      <SectionRule
        label="Tools it carries"
        tone="outline"
        meta={`${connection.tools.length} TOOLS`}
      />
      {connection.tools.map((name, index) => {
        const tool = tools[index];
        return (
          <div
            key={name}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-row px-5 py-3"
          >
            <span className="flex min-w-0 flex-col gap-1">
              <span className="font-mono text-[13px] text-fg">{name}</span>
              {tool ? (
                <span className="text-[12.5px] text-mute text-pretty">
                  {tool.description}
                </span>
              ) : null}
            </span>
            {tool ? (
              <span
                className={cn(
                  "shrink-0 font-mono text-[8.5px] tracking-[0.12em] uppercase",
                  tool.alwaysAsks
                    ? "text-hold"
                    : tool.readOnly
                      ? "text-faint"
                      : "text-dim",
                )}
              >
                {tool.alwaysAsks
                  ? "Always asks"
                  : tool.readOnly
                    ? "Read"
                    : "Write"}
              </span>
            ) : null}
          </div>
        );
      })}
      <p className="px-5 py-4 font-mono text-[9px] leading-[1.8] tracking-[0.12em] text-ghost uppercase">
        A tool runs for an agent only once that agent is granted this connection
        and a rule permits the tool.
      </p>
    </div>
  );
}
