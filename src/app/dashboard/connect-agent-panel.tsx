"use client";

import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { McpConfigTabs, WARDEN_KEY_PLACEHOLDER } from "./mcp-config-tabs";

export function ConnectAgentPanel() {
  // No configured public base URL, so the origin comes from the browser.
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  return (
    <section
      className="border-b border-line px-5 py-4"
      aria-labelledby="connect-agent-heading"
    >
      <h2 id="connect-agent-heading" className="sr-only">
        Client configuration
      </h2>
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-2 py-1 font-mono text-[9px] tracking-[0.14em] uppercase text-mute hover:text-fg">
          <ChevronRight
            size={12}
            strokeWidth={2.5}
            className="transition-transform group-open:rotate-90"
          />
          Copy client config
        </summary>
        <div className="mt-2 max-w-3xl">
          <McpConfigTabs
            mcpUrl={`${origin}/mcp`}
            agentKey={WARDEN_KEY_PLACEHOLDER}
            idPrefix="connect-agent"
          />
        </div>
      </details>
    </section>
  );
}
