"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Plus, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill, fieldClass } from "@/components/ui/console";
import { suggestSlugFrom } from "@/connections/naming";
import type { AppView, ConnectionView } from "@/connections/runtime";
import { cn } from "@/lib/utils";
import { CustomAppForm, type CreatedApp } from "./custom-app-form";
import { FieldError, Label } from "./form-bits";
import { TokenHelp } from "./token-help";

const SIGN_IN: Record<AppView["authentication"], string> = {
  oauth2: "OAuth",
  bearer: "Token",
  apiKey: "API key",
  none: "No sign-in",
};

type FieldErrors = Partial<
  Record<"name" | "slug" | "settings" | "token" | "client" | "form", string>
>;

function toolCounts(app: AppView): string {
  const reads = app.tools.filter((tool) => tool.readOnly).length;
  const writes = app.tools.length - reads;
  return `${app.tools.length} tools · ${reads} read · ${writes} write`;
}

function AppPicker({
  apps,
  connections,
  onPick,
  onCustom,
}: {
  apps: AppView[];
  connections: ConnectionView[];
  onPick: (app: AppView) => void;
  onCustom: () => void;
}) {
  const [query, setQuery] = useState("");
  const shown = apps.filter((app) =>
    `${app.name} ${app.description}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="border-b border-line px-5 py-3">
        <label className="flex items-center gap-2.5">
          <Search size={14} className="shrink-0 text-faint" aria-hidden />
          <span className="sr-only">Search apps</span>
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search apps"
            className="h-9 w-full bg-transparent text-[14px] text-fg outline-none placeholder:text-faint"
          />
        </label>
      </div>
      <ul className="max-h-[min(60vh,32rem)] overflow-y-auto">
        {shown.length === 0 ? (
          <li className="px-5 py-8 text-center font-mono text-[10px] tracking-[0.1em] uppercase text-faint">
            No app matches “{query}”.
          </li>
        ) : null}
        {shown.map((app) => {
          const added = connections.filter(
            (connection) => connection.appId === app.id,
          );
          const full = added.length > 0 && !app.canHaveMore;
          return (
            <li key={app.id} className="border-b border-row last:border-b-0">
              <button
                type="button"
                disabled={full}
                onClick={() => onPick(app)}
                className="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-5 py-3.5 text-left hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-[15px] tracking-[-0.015em] text-fg">
                    {app.name}
                  </span>
                  <span className="truncate text-[12.5px] text-mute">
                    {app.description}
                  </span>
                  <span className="font-mono text-[9px] tracking-[0.08em] text-faint uppercase">
                    {toolCounts(app)}
                    {added.length
                      ? ` · Added: ${added.map((each) => each.name).join(", ")}`
                      : ""}
                    {full ? " · One account only" : ""}
                  </span>
                </span>
                <StatusPill
                  tone={app.authentication === "none" ? "pass" : "mute"}
                >
                  {app.custom ? "Custom · " : ""}
                  {SIGN_IN[app.authentication]}
                </StatusPill>
              </button>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={onCustom}
        className="flex w-full cursor-pointer items-center gap-2.5 border-t border-line px-5 py-4 text-left hover:bg-hover"
      >
        <Plus size={13} className="shrink-0 text-mute" aria-hidden />
        <span className="flex flex-col gap-0.5">
          <span className="text-[14px] text-fg">Add a custom app</span>
          <span className="text-[12px] text-mute">
            Any MCP server, or an app definition of your own.
          </span>
        </span>
      </button>
    </>
  );
}

function SetUp({
  app,
  connections,
  initialToken,
  skipped,
  onAdded,
  onDeleted,
}: {
  app: AppView;
  connections: ConnectionView[];
  initialToken: string;
  skipped: string[];
  onAdded: (connection: ConnectionView) => void;
  onDeleted: () => void;
}) {
  const existing = connections.filter((each) => each.appId === app.id);
  const [name, setName] = useState(() => (existing.length ? "" : app.name));
  const [slugEdited, setSlugEdited] = useState(false);
  const [slug, setSlug] = useState(() =>
    existing.length ? "" : app.defaultSlug,
  );
  const [settings, setSettings] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      app.settings.map((field) => [field.name, field.default]),
    ),
  );
  const [token, setToken] = useState(initialToken);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});

  useEffect(() => {
    if (!slugEdited)
      setSlug(
        name.trim()
          ? suggestSlugFrom(
              app,
              name,
              new Set(connections.map((each) => each.slug)),
            )
          : "",
      );
  }, [app, connections, name, slugEdited]);

  const preview = useMemo(() => {
    if (!slug || !app.toolPrefix) return [];
    return app.tools.map((tool) => `${slug}_${tool.action}`);
  }, [app, slug]);
  const needsClient = app.authentication === "oauth2" && !app.clientConfigured;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      if (needsClient) {
        const saved = await fetch(`/api/apps/${app.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId, clientSecret }),
        });
        if (!saved.ok) {
          const body = (await saved.json().catch(() => ({}))) as {
            error?: string;
          };
          setErrors({
            client: body.error ?? "The client credentials were not saved.",
          });
          return;
        }
      }
      const response = await fetch("/api/connections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          appId: app.id,
          name,
          slug,
          settings,
          ...(app.authentication === "bearer" || app.authentication === "apiKey"
            ? { token }
            : {}),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        field?: keyof FieldErrors;
        authorizeUrl?: string;
        connection?: ConnectionView;
      };
      if (!response.ok) {
        setErrors({
          [body.field ?? "form"]: body.error ?? "That did not work.",
        });
        return;
      }
      if (body.authorizeUrl) {
        window.location.assign(body.authorizeUrl);
        return;
      }
      if (body.connection) onAdded(body.connection);
    } catch {
      setErrors({ form: "Warden did not answer. Nothing was added." });
    } finally {
      setBusy(false);
    }
  }

  async function deleteApp() {
    setBusy(true);
    setErrors({});
    try {
      const response = await fetch(`/api/custom-apps/${app.id}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setErrors({ form: body.error ?? "The app was not deleted." });
        return;
      }
      onDeleted();
    } catch {
      setErrors({ form: "Warden did not answer. Nothing was deleted." });
    } finally {
      setBusy(false);
    }
  }

  const tokenApp =
    app.authentication === "bearer" || app.authentication === "apiKey";

  return (
    <form onSubmit={submit} noValidate>
      <div className="flex flex-col gap-5 px-5 py-5">
        {skipped.length ? (
          <div className="border-l-2 border-l-hold bg-hold/5 px-3 py-2 text-[12px] text-mute text-pretty">
            <span className="text-fg">
              {skipped.length} tool{skipped.length === 1 ? " was" : "s were"}{" "}
              left out
            </span>{" "}
            because Warden cannot check their inputs: {skipped.join("; ")}
          </div>
        ) : null}
        <label>
          <Label>Name</Label>
          <input
            autoFocus
            required
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={`e.g. ${app.name} Work`}
            aria-invalid={Boolean(errors.name)}
            className={fieldClass}
          />
          {existing.length && !errors.name ? (
            <p className="mt-1.5 text-[12px] text-faint">
              You already have {existing.map((each) => each.name).join(", ")}.
              Name this one so you can tell them apart.
            </p>
          ) : null}
          <FieldError message={errors.name} />
        </label>

        <div>
          <Label hint={`up to ${app.maxSlugLength} characters`}>ID</Label>
          <input
            required
            value={slug}
            spellCheck={false}
            onChange={(event) => {
              setSlugEdited(true);
              setSlug(event.target.value.toLowerCase());
            }}
            aria-label="ID"
            aria-invalid={Boolean(errors.slug)}
            className={cn(fieldClass, "font-mono text-[13px]")}
          />
          <FieldError message={errors.slug} />
          {preview.length ? (
            <p className="mt-1.5 text-[12px] leading-5 text-faint">
              Agents will see{" "}
              <code className="font-mono text-dim">{preview[0]}</code>
              {preview[1] ? (
                <>
                  , <code className="font-mono text-dim">{preview[1]}</code>
                </>
              ) : null}
              {preview.length > 2 ? ` and ${preview.length - 2} more` : ""}. The
              ID cannot change later: agents and rules name tools by it.
            </p>
          ) : null}
        </div>

        {app.settings.map((field) => (
          <label key={field.name}>
            <Label>{field.label}</Label>
            <input
              value={settings[field.name] ?? ""}
              spellCheck={false}
              onChange={(event) =>
                setSettings((current) => ({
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
        <FieldError message={errors.settings} />

        <div className="border-t border-line pt-5">
          {app.authentication === "none" ? (
            <p className="text-[13px] text-mute">
              Nothing to sign in. {app.name} needs no credential, so its tools
              are ready as soon as it is added.
            </p>
          ) : tokenApp ? (
            <label>
              <Label>Token</Label>
              <div className="mb-2">
                <TokenHelp help={app.tokenHelp} />
              </div>
              <input
                type="password"
                required
                autoComplete="off"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder={`Paste the ${app.name} token`}
                aria-invalid={Boolean(errors.token)}
                className={fieldClass}
              />
              <p className="mt-1.5 text-[12px] text-faint">
                Sealed in Warden’s vault and never shown to an agent.
                {app.knowsAccounts
                  ? " Warden checks it with the provider before saving."
                  : ""}
              </p>
              <FieldError message={errors.token} />
            </label>
          ) : (
            <div className="flex flex-col gap-3">
              {needsClient ? (
                <>
                  <p className="text-[13px] text-mute text-pretty">
                    First, the OAuth client Warden signs in with. Every{" "}
                    {app.name} account you add uses this one.
                  </p>
                  <input
                    required
                    autoComplete="off"
                    spellCheck={false}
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
                  {app.redirectUri ? (
                    <p className="font-mono text-[9.5px] leading-[1.7] tracking-[0.06em] text-faint">
                      ALLOW THIS CALLBACK URL AT THE PROVIDER
                      <br />
                      <span className="break-all text-dim">
                        {app.redirectUri}
                      </span>
                    </p>
                  ) : null}
                  <FieldError message={errors.client} />
                </>
              ) : (
                <p className="text-[13px] text-mute text-pretty">
                  You’ll sign in to {app.name} next and choose the account. It’s
                  added when {app.name} sends you back.
                </p>
              )}
              <FieldError message={errors.token} />
            </div>
          )}
        </div>
        <FieldError message={errors.form} />
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-4">
        {app.custom ? (
          confirmDelete ? (
            <span className="mr-auto flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="deny"
                disabled={busy}
                onClick={() => void deleteApp()}
              >
                Delete app and its connections
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setConfirmDelete(false)}
              >
                Keep
              </Button>
            </span>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="mr-auto"
              onClick={() => setConfirmDelete(true)}
            >
              Delete custom app
            </Button>
          )
        ) : null}
        <Button type="submit" disabled={busy || !name.trim() || !slug}>
          {busy
            ? "Working…"
            : app.authentication === "oauth2"
              ? `Continue to ${app.name}`
              : `Add ${name.trim() || app.name}`}
        </Button>
      </div>
    </form>
  );
}

export function AddAppSheet({
  apps: initialApps,
  connections,
  initialApp,
  onClose,
  onAdded,
  onAppsChanged,
}: {
  apps: AppView[];
  connections: ConnectionView[];
  initialApp?: string;
  onClose: () => void;
  onAdded: (connection: ConnectionView) => void;
  onAppsChanged: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [apps, setApps] = useState(initialApps);
  const [custom, setCustom] = useState(false);
  const [created, setCreated] = useState<CreatedApp | null>(null);
  const [picked, setPicked] = useState<AppView | null>(
    () => apps.find((app) => app.id === initialApp) ?? null,
  );

  function back() {
    setPicked(null);
    setCustom(false);
    setCreated(null);
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="add-app-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto w-[min(94vw,36rem)] border border-edge bg-ground p-0 text-fg shadow-2xl backdrop:bg-ground/80"
    >
      <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-5">
        <div className="min-w-0">
          {picked || custom ? (
            <button
              type="button"
              onClick={back}
              className="flex cursor-pointer items-center gap-1.5 font-mono text-[9px] tracking-[0.14em] text-mute uppercase hover:text-fg"
            >
              <ArrowLeft size={12} aria-hidden /> All apps
            </button>
          ) : (
            <p className="eyebrow">Step 1 of 2</p>
          )}
          <h2
            id="add-app-title"
            className="mt-2 text-[26px] font-medium tracking-[-0.035em]"
          >
            {picked
              ? `Add ${picked.name}`
              : custom
                ? "Add a custom app"
                : "Add an app"}
          </h2>
          {picked ? (
            <p className="mt-1 text-[13px] text-mute text-pretty">
              {picked.description}
            </p>
          ) : null}
          {picked?.cost ? (
            <p className="mt-3 border-l-2 border-l-hold bg-hold/5 px-3 py-2 text-[12px] text-mute text-pretty">
              <span className="text-fg">Paid per call.</span> {picked.cost}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Close"
          onClick={onClose}
        >
          <X size={15} />
        </Button>
      </div>
      {picked ? (
        <SetUp
          key={picked.id}
          app={picked}
          connections={connections}
          initialToken={created?.app.id === picked.id ? created.token : ""}
          skipped={created?.app.id === picked.id ? created.skipped : []}
          onAdded={onAdded}
          onDeleted={() => {
            setApps((current) => current.filter((app) => app.id !== picked.id));
            back();
            onAppsChanged();
          }}
        />
      ) : custom ? (
        <CustomAppForm
          onCreated={(result) => {
            setApps((current) => [
              ...current.filter((app) => app.id !== result.app.id),
              result.app,
            ]);
            setCreated(result);
            setCustom(false);
            setPicked(result.app);
            onAppsChanged();
          }}
        />
      ) : (
        <AppPicker
          apps={apps}
          connections={connections}
          onPick={setPicked}
          onCustom={() => setCustom(true)}
        />
      )}
    </dialog>
  );
}
