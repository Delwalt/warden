"use client";

import { useEffect, useState } from "react";
import { CloudOff, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// A lost network on a phone is not a fault, so it must not read like one.
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    setOffline(!navigator.onLine);
    const read = () => setOffline(!navigator.onLine);
    window.addEventListener("online", read);
    window.addEventListener("offline", read);
    return () => {
      window.removeEventListener("online", read);
      window.removeEventListener("offline", read);
    };
  }, []);

  return (
    <div
      role="alert"
      className={cn(
        "border px-5 py-4 sm:flex sm:items-center sm:gap-4",
        offline ? "border-hold/50 bg-hold/5" : "border-stop/50 bg-stop/5",
      )}
    >
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.14em]",
            offline ? "text-hold" : "text-stop",
          )}
        >
          {offline ? (
            <CloudOff size={13} strokeWidth={2.5} className="shrink-0" />
          ) : null}
          {offline ? "Offline" : "Something broke"}
        </p>
        <h1 className="mt-2 text-[19px] font-medium tracking-[-0.025em] text-fg">
          {offline
            ? "This screen needs Warden"
            : "This screen could not be drawn"}
        </h1>
        <p className="mt-1.5 max-w-[64ch] text-[13px] leading-6 text-mute text-pretty">
          {offline
            ? "It will load as soon as this device is back on the network."
            : "Warden itself is unaffected: no policy changed."}{" "}
          Anything held is still held.
          {!offline && error.digest ? ` Reference ${error.digest}.` : null}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="mt-4 shrink-0 sm:mt-0"
        onClick={reset}
      >
        <RotateCw size={13} strokeWidth={2.5} />
        Try again
      </Button>
    </div>
  );
}
