import { ExternalLink } from "lucide-react";
import type { AppView } from "@/connections/runtime";

export function TokenHelp({ help }: { help: AppView["tokenHelp"] }) {
  if (!help) return null;
  return (
    <p className="text-[12px] text-mute text-pretty">
      {help.text}
      {help.url ? (
        <>
          {help.text ? " " : null}
          <a
            href={help.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 whitespace-nowrap text-fg underline decoration-line underline-offset-2 hover:decoration-fg"
          >
            Create one <ExternalLink size={11} aria-hidden />
          </a>
        </>
      ) : null}
    </p>
  );
}
