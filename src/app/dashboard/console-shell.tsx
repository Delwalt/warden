"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CloudOff, LogOut, ShieldCheck, Smartphone } from "lucide-react";
import { cn } from "@/lib/utils";
import { ApprovalToasts } from "./approval-toasts";
import { usePushReconcile } from "./devices/push-client";
import { applyTheme, ThemeToggle, type Theme } from "./theme-toggle";

interface Section {
  href: string;
  label: string;
  crumb: string;
}

const SECTIONS: Section[] = [
  {
    href: "/dashboard/approvals",
    label: "Approvals",
    crumb: "ANSWERING / FIVE TO TWENTY SECONDS",
  },
  {
    href: "/dashboard/apps",
    label: "Apps",
    crumb: "CONFIGURE / DESK WORK",
  },
  {
    href: "/dashboard/api-keys",
    label: "Agents",
    crumb: "CONFIGURE / DESK WORK",
  },
  {
    href: "/dashboard/audit",
    label: "Audit & logs",
    crumb: "RECORD / IMMUTABLE",
  },
  {
    href: "/dashboard/devices",
    label: "Devices",
    crumb: "ANSWERING / WHO CAN ANSWER",
  },
];

const HANDHELD = [
  { href: "/dashboard/approvals", label: "Approvals", icon: ShieldCheck },
  { href: "/dashboard/devices", label: "Devices", icon: Smartphone },
];

/** Polled rather than pushed: a socket for one integer is not worth its reconnect logic. */
function usePendingCount(): number | null {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    const read = async () => {
      try {
        const response = await fetch("/api/approvals", { cache: "no-store" });
        if (!response.ok) return;
        const body = (await response.json()) as { pending: unknown[] };
        if (active) setCount(body.pending.length);
      } catch {}
    };
    void read();
    const timer = window.setInterval(() => void read(), 20_000);
    const wake = () => {
      if (document.visibilityState === "visible") void read();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("warden:approvals-changed", read);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("warden:approvals-changed", read);
    };
  }, []);

  return count;
}

// Badging API is absent on most desktops and, on iOS, granted only to an
// installed PWA with notification permission.
function useAppBadge(count: number | null): void {
  useEffect(() => {
    if (count === null) return;
    const badge = navigator as Navigator & {
      setAppBadge?: (n?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };

    if (count > 0) void badge.setAppBadge?.(count).catch(() => {});
    else void badge.clearAppBadge?.().catch(() => {});
  }, [count]);
}

/** `navigator.onLine` only knows the interface; screens still report their own failures. */
function useOnline(): boolean {
  const [online, setOnline] = useState(true);

  useEffect(() => {
    const read = () => setOnline(navigator.onLine);
    read();
    window.addEventListener("online", read);
    window.addEventListener("offline", read);
    return () => {
      window.removeEventListener("online", read);
      window.removeEventListener("offline", read);
    };
  }, []);

  return online;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function Wordmark() {
  return (
    <Link
      href="/dashboard/approvals"
      className="grid grid-cols-[56px_minmax(0,1fr)] border-b border-line"
    >
      <span className="grid h-14 place-items-center bg-white">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/warden-mark-dark.svg"
          alt="Warden"
          width={34}
          height={27}
        />
      </span>
      <span className="flex flex-col justify-center gap-[3px] border-l border-line pl-3.5">
        <span className="font-mono text-[13px] font-bold tracking-[0.22em] text-fg">
          WARDEN
        </span>
        <span className="font-mono text-[7px] tracking-[0.16em] text-faint">
          ACCESS WITH INTENT
        </span>
      </span>
    </Link>
  );
}

export function ConsoleShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const pending = usePendingCount();
  useAppBadge(pending);

  usePushReconcile();
  const online = useOnline();
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    setTheme(
      document.documentElement.dataset.theme === "light" ? "light" : "dark",
    );
  }, []);

  useEffect(() => {
    if (theme) applyTheme(theme);
  }, [theme]);
  const isActive = (href: string) => pathname === href;
  const current = SECTIONS.find((section) => isActive(section.href));

  const waiting = pending ?? 0;
  const waitLabel = waiting
    ? `${pad(waiting)} ${waiting === 1 ? "CALL" : "CALLS"} WAITING`
    : "NOTHING WAITING";
  const waitTone = waiting ? "text-hold" : "text-pass";
  const waitFill = waiting ? "bg-hold" : "bg-pass";

  return (
    // On a handset the nav is the last row of a fixed-height column rather than
    // `position: fixed`, which iOS resolves against a viewport that shifts with
    // its chrome.
    <div className="flex h-[100dvh] flex-col overflow-hidden lg:grid lg:h-auto lg:min-h-screen lg:grid-cols-[204px_minmax(0,1fr)] lg:overflow-visible">
      <ApprovalToasts />

      <div className="hidden border-r border-line lg:block">
        <aside className="sticky top-0 flex h-screen flex-col">
          <Wordmark />

          <nav className="flex flex-col" aria-label="Console">
            {SECTIONS.map((section, index) => {
              const active = isActive(section.href);
              return (
                <Link
                  key={section.href}
                  href={section.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-line px-3.5 py-3 transition-colors",
                    active ? "bg-fg" : "hover:bg-hover",
                  )}
                >
                  <span
                    className={cn(
                      "font-mono text-[10px]",
                      active ? "text-ground/55" : "text-ghost",
                    )}
                  >
                    {pad(index + 1)}
                  </span>
                  <span
                    className={cn(
                      "text-[13px] tracking-[-0.01em]",
                      active ? "text-ground" : "text-dim",
                    )}
                  >
                    {section.label}
                  </span>
                  {section.label === "Approvals" && pending ? (
                    <span
                      className={cn(
                        "whitespace-nowrap px-[5px] py-[2px] font-mono text-[9px] tracking-[0.06em]",
                        active
                          ? "bg-ground/12 text-ground/70"
                          : "bg-hold text-ground",
                      )}
                    >
                      {pending > 99 ? "99+" : pending}
                      <span className="sr-only"> waiting</span>
                    </span>
                  ) : null}
                </Link>
              );
            })}
          </nav>

          <div className="mt-auto border-t border-line">
            <div className="flex flex-col gap-[7px] border-b border-line p-3.5">
              <span className="font-mono text-[8px] tracking-[0.18em] text-faint">
                MCP ENDPOINT
              </span>
              <span className="font-mono text-[10px] break-all text-dim">
                /mcp
              </span>
              <span
                className={cn(
                  "flex items-center gap-1.5 font-mono text-[9px] tracking-[0.1em]",
                  online ? "text-pass" : "text-hold",
                )}
              >
                <span
                  className={cn("size-[5px]", online ? "bg-pass" : "bg-hold")}
                />
                {online ? "REACHABLE" : "NO NETWORK"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <form className="flex-1" action="/api/auth/logout" method="post">
                <button className="block w-full cursor-pointer px-3.5 py-3 text-left font-mono text-[9px] tracking-[0.18em] text-mute transition-colors hover:bg-stop hover:text-ground">
                  LOG OUT
                </button>
              </form>
              <ThemeToggle theme={theme} onChange={setTheme} />
            </div>
          </div>
        </aside>
      </div>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain lg:overflow-visible">
        {/* `shrink-0`: min-h-14 is border-box, so a shrinking header lets the
            notch padding eat the logo. */}
        <header className="pt-safe sticky top-0 z-30 flex min-h-14 shrink-0 items-center justify-between border-b border-line bg-ground pr-4 pl-0 lg:hidden">
          <Link href="/dashboard/approvals" className="flex items-center">
            <span className="grid size-14 place-items-center border-r border-line bg-white">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/brand/warden-mark-dark.svg"
                alt="Warden"
                width={34}
                height={27}
              />
            </span>
            <span className="ml-3.5 font-mono text-[13px] font-bold tracking-[0.22em] text-fg">
              WARDEN
            </span>
          </Link>
          <div className="flex items-center gap-1">
            <ThemeToggle theme={theme} onChange={setTheme} />
            <form action="/api/auth/logout" method="post">
              <button
                className="flex size-9 cursor-pointer items-center justify-center text-mute"
                aria-label="Log out"
              >
                <LogOut size={17} />
              </button>
            </form>
          </div>
        </header>

        <div className="hidden h-[34px] items-center gap-3 border-b border-line px-5 lg:flex">
          <span className="size-1.5 rotate-45 border border-faint" />
          <span className="whitespace-nowrap font-mono text-[9px] tracking-[0.2em] text-mute">
            {current?.crumb ?? "WARDEN"}
          </span>
          <span className="dotted h-[5px] min-w-5 flex-1" />
          <span
            className={cn(
              "whitespace-nowrap font-mono text-[9px] tracking-[0.16em]",
              waitTone,
            )}
          >
            {waitLabel}
          </span>
          <span className={cn("blink size-1.5", waitFill)} />
        </div>

        <div className="flex min-w-0 flex-1 flex-col px-5 pt-6 pb-8 lg:pb-16">
          {online ? null : (
            <p
              role="status"
              className="mb-6 flex items-center gap-2.5 border border-hold/40 bg-hold/10 px-4 py-2.5 font-mono text-[10px] uppercase leading-relaxed tracking-[0.1em] text-hold"
            >
              <CloudOff size={15} strokeWidth={2} className="shrink-0" />
              You are offline. Nothing below is live, and no decision will reach
              Warden until you are back.
            </p>
          )}
          {children}
        </div>

        <div className="hidden h-8 items-center gap-3 border-t border-line px-5 lg:flex">
          <span className="whitespace-nowrap font-mono text-[8.5px] tracking-[0.18em] text-ghost">
            WARDEN {process.env.NEXT_PUBLIC_WARDEN_VERSION}
          </span>
          <span className="dotted h-[5px] min-w-3 flex-1 opacity-60" />
          <span className="whitespace-nowrap font-mono text-[8.5px] tracking-[0.18em] text-ghost">
            CONTROLLED ACCESS FOR A MORE CAPABLE WORLD
          </span>
          <span className="size-1.5 rotate-45 bg-edge" />
        </div>
      </main>

      {/* Static padding, not env(safe-area-inset-bottom): iOS reports that
          inset as 0 or 34px depending on state. */}
      <nav
        aria-label="Console"
        className="flex shrink-0 border-t border-line bg-ground pb-4 lg:hidden"
      >
        {HANDHELD.map((section) => {
          const active = isActive(section.href);
          return (
            <Link
              key={section.href}
              href={section.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex flex-1 flex-col items-center gap-1 py-2.5 font-mono text-[9px] tracking-[0.14em]",
                active ? "text-fg" : "text-faint",
              )}
            >
              <span className="relative">
                <section.icon size={19} strokeWidth={2} />
                {section.label === "Approvals" && pending ? (
                  <span className="absolute -top-1 -right-2 inline-flex h-4 min-w-4 items-center justify-center bg-hold px-1 font-mono text-[9px] font-bold text-ground">
                    {pending > 9 ? "9+" : pending}
                  </span>
                ) : null}
              </span>
              {section.label.toUpperCase()}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
