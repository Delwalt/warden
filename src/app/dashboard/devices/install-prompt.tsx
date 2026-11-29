"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SectionRule } from "@/components/ui/console";
import { isIosSafari } from "./platform";
import { isStandaloneDisplay } from "./standalone";

// iOS delivers web push only to an installed app.

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function InstallPrompt() {
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [needsIosSteps, setNeedsIosSteps] = useState(false);

  useEffect(() => {
    setInstalled(isStandaloneDisplay());
    setNeedsIosSteps(
      isIosSafari(navigator.userAgent) && !isStandaloneDisplay(),
    );

    // Holding on to the event is the only way to offer the install later.
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPromptEvent);
    };
    const onInstalled = () => {
      setPrompt(null);
      setInstalled(true);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (installed) {
    return null;
  }

  if (!prompt && !needsIosSteps) return null;

  return (
    <>
      <SectionRule label="Install this device first" tone="outline" />
      <div className="px-5 py-5">
        {needsIosSteps ? (
          <ol className="flex max-w-[52ch] list-none flex-col gap-1.5 text-[13px] leading-6 text-mute">
            <li className="flex gap-3">
              <span className="font-mono text-[10px] text-faint">01</span>
              Tap Share in Safari&rsquo;s toolbar.
            </li>
            <li className="flex gap-3">
              <span className="font-mono text-[10px] text-faint">02</span>
              Choose Add to Home Screen.
            </li>
            <li className="flex gap-3">
              <span className="font-mono text-[10px] text-faint">03</span>
              Open Warden from the home screen, then enrol this phone below.
            </li>
          </ol>
        ) : (
          <div className="flex flex-wrap items-center gap-4">
            <Button
              onClick={() => {
                void prompt?.prompt();
              }}
            >
              Install Warden
            </Button>
            <span className="font-mono text-[9.5px] tracking-[0.1em] uppercase text-faint">
              Held calls reach an installed app with no tab open
            </span>
          </div>
        )}
      </div>
    </>
  );
}
