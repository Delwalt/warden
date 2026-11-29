"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/console";

export function IssueAgentModal({
  busy,
  error,
  onClose,
  onIssue,
}: {
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onIssue: (name: string) => Promise<void>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="issue-agent-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
      className="m-auto w-[min(92vw,32rem)] border border-edge bg-ground p-0 text-fg shadow-2xl backdrop:bg-ground/80"
    >
      <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-5">
        <div>
          <p className="eyebrow">New identity</p>
          <h2
            id="issue-agent-title"
            className="mt-2 text-[26px] font-medium tracking-[-0.035em]"
          >
            Issue an agent key
          </h2>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Close"
          disabled={busy}
          onClick={onClose}
        >
          <X size={15} />
        </Button>
      </div>
      <form
        className="p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void onIssue(name.trim());
        }}
      >
        <label
          className="font-mono text-[9px] tracking-[0.18em] uppercase text-faint"
          htmlFor="key-name"
        >
          Agent name
        </label>
        <input
          id="key-name"
          className={`${fieldClass} mt-2 w-full`}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={100}
          required
          autoFocus
          placeholder="e.g. Research agent"
        />
        <p className="mt-3 text-[12.5px] leading-5 text-mute">
          The key is shown once. This agent remains unable to act until you
          grant apps and save a policy.
        </p>
        {error ? (
          <p
            role="alert"
            className="mt-4 border-l-2 border-stop bg-stop/5 px-3 py-2 text-[12px] text-stop"
          >
            {error}
          </p>
        ) : null}
        <div className="mt-6 flex justify-end gap-2 border-t border-line pt-4">
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            {busy ? "Issuing…" : "Issue key"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
