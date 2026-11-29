"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/console";
import type { AppView } from "@/connections/runtime";
import { cn } from "@/lib/utils";
import { FieldError, Label } from "./form-bits";

type Mode = "mcp" | "json";

export interface CreatedApp {
  app: AppView;
  token: string;
  skipped: string[];
}

const EXAMPLE = `{
  "id": "status",
  "metadata": { "name": "Status", "description": "…", "icon": "server", "version": "1" },
  "authentication": { "type": "bearer" },
  "tools": [ … ]
}`;

export function CustomAppForm({
  onCreated,
}: {
  onCreated: (created: CreatedApp) => void;
}) {
  const [mode, setMode] = useState<Mode>("mcp");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadFile(file: File | undefined) {
    if (file) setSource(await file.text());
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    let body: unknown;
    if (mode === "mcp") {
      body = { mcp: { name, url, token } };
    } else {
      try {
        body = { definition: JSON.parse(source) };
      } catch {
        setError("That is not valid JSON.");
        return;
      }
    }
    setBusy(true);
    try {
      const response = await fetch("/api/custom-apps", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = (await response.json().catch(() => ({}))) as {
        error?: string;
        app?: AppView;
        skipped?: string[];
      };
      if (!response.ok || !answer.app) {
        setError(answer.error ?? "The app was not saved.");
        return;
      }
      onCreated({
        app: answer.app,
        token: mode === "mcp" ? token : "",
        skipped: answer.skipped ?? [],
      });
    } catch {
      setError("Warden did not answer. Nothing was saved.");
    } finally {
      setBusy(false);
    }
  }

  const ready = mode === "mcp" ? name.trim() && url.trim() : source.trim();

  return (
    <form onSubmit={submit} noValidate>
      <div role="tablist" className="flex border-b border-line">
        {(
          [
            ["mcp", "MCP server"],
            ["json", "Definition file"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mode === id}
            onClick={() => {
              setMode(id);
              setError(null);
            }}
            className={cn(
              "cursor-pointer border-r border-line px-5 py-3 font-mono text-[9.5px] tracking-[0.16em] uppercase",
              mode === id ? "bg-card text-card-fg" : "text-mute hover:bg-hover",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-5 px-5 py-5">
        {mode === "mcp" ? (
          <>
            <p className="text-[13px] text-mute text-pretty">
              Warden reads the server’s tools and puts every call behind your
              rules and approvals. Agents talk to Warden, never to the server.
            </p>
            <label>
              <Label>Name</Label>
              <input
                autoFocus
                maxLength={40}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Linear"
                className={fieldClass}
              />
            </label>
            <label>
              <Label hint="Streamable HTTP">Server address</Label>
              <input
                value={url}
                spellCheck={false}
                inputMode="url"
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://mcp.example.com/mcp"
                className={cn(fieldClass, "font-mono text-[13px]")}
              />
            </label>
            <label>
              <Label hint="optional">Bearer token</Label>
              <input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="Leave empty if the server needs none"
                className={fieldClass}
              />
              <p className="mt-1.5 text-[12px] text-faint">
                Used now to list the tools, then sealed in Warden’s vault.
              </p>
            </label>
          </>
        ) : (
          <label>
            <Label hint="same format as apps/*.json">App definition</Label>
            <textarea
              autoFocus
              rows={12}
              spellCheck={false}
              value={source}
              onChange={(event) => setSource(event.target.value)}
              placeholder={EXAMPLE}
              className={cn(fieldClass, "leading-5")}
            />
            <span className="mt-2 flex items-center gap-3 text-[12px] text-faint">
              <input
                type="file"
                accept="application/json,.json"
                onChange={(event) => void loadFile(event.target.files?.[0])}
                className="text-[12px] file:mr-3 file:cursor-pointer file:border file:border-edge file:bg-transparent file:px-3 file:py-1.5 file:font-mono file:text-[9px] file:tracking-[0.14em] file:text-dim file:uppercase"
              />
            </span>
          </label>
        )}
        <FieldError message={error ?? undefined} />
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-4">
        <Button type="submit" disabled={busy || !ready}>
          {busy
            ? mode === "mcp"
              ? "Reading tools…"
              : "Saving…"
            : mode === "mcp"
              ? "Read tools"
              : "Save app"}
        </Button>
      </div>
    </form>
  );
}
