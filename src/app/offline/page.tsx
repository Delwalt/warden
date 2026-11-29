import { ButtonLink } from "@/components/ui/button";

// Served from cache with nothing else available: no cookies, database or fetches.
export default function OfflinePage() {
  return (
    <main className="grain flex min-h-screen flex-col items-center justify-center bg-ground px-5 py-12">
      <div className="w-full max-w-[380px]">
        <div className="grid grid-cols-[56px_minmax(0,1fr)] border border-line bg-ground">
          <span className="grid h-14 place-items-center bg-white">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/brand/warden-mark-dark.svg"
              alt=""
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
        </div>

        <section className="border border-t-0 border-line bg-ground">
          <div className="flex items-center gap-3 border-b border-line px-5 py-3.5">
            <span className="size-1.5 shrink-0 rotate-45 bg-hold" />
            <span className="whitespace-nowrap font-mono text-[9px] font-semibold uppercase tracking-[0.2em] text-fg">
              No network
            </span>
            <span className="dotted h-[5px] min-w-3 flex-1" />
            <span className="whitespace-nowrap font-mono text-[9px] uppercase tracking-[0.14em] text-faint">
              Cached page
            </span>
          </div>

          <div className="px-5 py-6">
            <h1 className="text-[26px] font-medium leading-none tracking-[-0.03em] text-fg">
              Warden is unreachable
            </h1>
            <p className="mt-3 text-[13px] leading-6 text-mute text-pretty">
              This device is offline, or cannot reach Warden’s network. Nothing
              was decided while you were away — anything held is still held.
            </p>
            <ButtonLink href="/dashboard/approvals" className="mt-5">
              Try again
            </ButtonLink>
          </div>
        </section>
      </div>
    </main>
  );
}
