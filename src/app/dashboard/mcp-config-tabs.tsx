"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

// Only the key-creation view may pass a real plaintext key; everyone else passes this.
export const WARDEN_KEY_PLACEHOLDER = "<YOUR_WARDEN_KEY>";

const CLIENT_FORMATS = [
  { id: "direct", label: "Direct HTTP" },
  { id: "mcp-remote", label: "mcp-remote bridge" },
] as const;

type ClientFormatId = (typeof CLIENT_FORMATS)[number]["id"];

function directHttpSnippet(mcpUrl: string, agentKey: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        warden: {
          type: "http",
          url: mcpUrl,
          headers: { Authorization: `Bearer ${agentKey}` },
        },
      },
    },
    null,
    2,
  );
}

function mcpRemoteBridgeSnippet(mcpUrl: string, agentKey: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        warden: {
          command: "npx",
          // Passed through env: a space inside an argument breaks on Windows.
          args: [
            "-y",
            "mcp-remote",
            mcpUrl,
            "--header",
            "Authorization:${WARDEN_KEY}",
          ],
          env: { WARDEN_KEY: `Bearer ${agentKey}` },
        },
      },
    },
    null,
    2,
  );
}

export function McpConfigTabs({
  mcpUrl,
  agentKey,
  idPrefix,
}: {
  mcpUrl: string;
  agentKey: string;
  idPrefix: string;
}) {
  const [format, setFormat] = useState<ClientFormatId>("direct");
  const [copied, setCopied] = useState(false);

  const snippet =
    format === "direct"
      ? directHttpSnippet(mcpUrl, agentKey)
      : mcpRemoteBridgeSnippet(mcpUrl, agentKey);

  async function copySnippet(): Promise<void> {
    await navigator.clipboard.writeText(snippet);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div>
      <div
        role="tablist"
        aria-label="MCP client format"
        className="flex flex-wrap gap-px"
      >
        {CLIENT_FORMATS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${option.id}`}
            aria-selected={format === option.id}
            aria-controls={`${idPrefix}-panel`}
            onClick={() => {
              setFormat(option.id);
              setCopied(false);
            }}
            className={`cursor-pointer border px-3 py-2 font-mono text-[9px] tracking-[0.14em] uppercase transition-colors ${
              format === option.id
                ? "border-fg bg-fg text-ground"
                : "border-edge text-mute hover:border-fg hover:text-fg"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div
        id={`${idPrefix}-panel`}
        role="tabpanel"
        aria-labelledby={`${idPrefix}-tab-${format}`}
        className="mt-3"
      >
        <pre className="overflow-x-auto bg-inset p-4 font-mono text-[11.5px] leading-[1.7] text-dim">
          {snippet}
        </pre>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2"
          onClick={() => void copySnippet()}
        >
          {copied ? "Copied" : "Copy snippet"}
        </Button>
      </div>
    </div>
  );
}
