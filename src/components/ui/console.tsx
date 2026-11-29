import type { ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function Panel({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("border border-line bg-transparent", className)}
      {...props}
    >
      {children}
    </div>
  );
}

export function SectionRule({
  label,
  tone = "bone",
  meta,
  action,
  className,
}: {
  label: string;
  tone?: "bone" | "hold" | "pass" | "stop" | "outline";
  meta?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const diamond =
    tone === "outline"
      ? "border border-mute"
      : { bone: "bg-fg", hold: "bg-hold", pass: "bg-pass", stop: "bg-stop" }[
          tone
        ];
  return (
    <div
      className={cn(
        "flex items-center gap-3 border-b border-line px-5 py-3.5",
        className,
      )}
    >
      <span className={cn("size-1.5 shrink-0 rotate-45", diamond)} />
      <span className="whitespace-nowrap font-mono text-[9px] font-semibold uppercase tracking-[0.2em] text-fg">
        {label}
      </span>
      <span className="dotted h-[5px] min-w-3 flex-1" />
      {meta ? (
        <span className="whitespace-nowrap font-mono text-[9px] uppercase tracking-[0.14em] text-faint">
          {meta}
        </span>
      ) : null}
      {action}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  blurb,
  aside,
}: {
  eyebrow: string;
  title: string;
  blurb?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <header className="grain -mx-5 -mt-6 mb-6 flex flex-wrap items-end justify-between gap-5 border-b border-line px-5 py-6">
      <div className="flex min-w-0 flex-col gap-2">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="text-[32px] font-medium leading-none tracking-[-0.035em] text-fg sm:text-[40px]">
          {title}
        </h1>
        {blurb ? (
          <p className="max-w-[64ch] text-[13.5px] text-mute text-pretty">
            {blurb}
          </p>
        ) : null}
      </div>
      {aside}
    </header>
  );
}

// Filled chips, never outlines, so the three tones stay distinct in a column of rows.
const TONE_CLASS = {
  hold: "bg-hold/15 text-hold",
  pass: "bg-pass/15 text-pass",
  stop: "bg-stop/15 text-stop",
  mute: "bg-mute/15 text-mute",
} as const;

const TONE_SOLID = {
  hold: "bg-hold text-on-hold",
  pass: "bg-pass text-on-pass",
  stop: "bg-stop text-on-stop",
  mute: "bg-mute text-ground",
} as const;

export type Tone = keyof typeof TONE_CLASS;

export function StatusPill({
  tone,
  solid = false,
  children,
  className,
}: {
  tone: Tone;
  solid?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 px-2 py-1 font-mono text-[9px] font-bold uppercase tracking-[0.14em]",
        (solid ? TONE_SOLID : TONE_CLASS)[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Fills with the accent, not a status colour, so it never reads as "allowed". */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex size-11 shrink-0 cursor-pointer items-center justify-center transition-[filter,transform] active:translate-y-px active:brightness-90 disabled:cursor-not-allowed disabled:translate-y-0 disabled:opacity-40",
      )}
    >
      <span
        className={cn(
          "flex h-5 w-[38px] items-center border p-[3px] transition-colors",
          checked ? "border-accent bg-accent" : "border-edge bg-transparent",
        )}
      >
        <span
          className={cn(
            "size-3 transition-transform",
            checked ? "translate-x-[18px] bg-ground" : "bg-faint",
          )}
        />
      </span>
    </button>
  );
}

export function EmptyState({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="grain border border-line px-6 py-12">
      <p className="text-[26px] font-medium tracking-[-0.03em] text-mute">
        {title}
      </p>
      {children ? (
        <p className="mt-2.5 max-w-[52ch] font-mono text-[10px] uppercase leading-[1.8] tracking-[0.1em] text-faint">
          {children}
        </p>
      ) : null}
    </div>
  );
}

/** Hidden below `lg` rather than blocked by user agent, so it stays a layout decision. */
export function DesktopOnly({
  what,
  children,
}: {
  what: string;
  children: ReactNode;
}) {
  return (
    <>
      <div className="hidden lg:block">{children}</div>
      <div className="lg:hidden">
        <Panel className="p-6">
          <p className="text-lg font-medium tracking-[-0.02em] text-fg">
            {what} is a desk screen
          </p>
          <p className="mt-2.5 font-mono text-[10px] uppercase leading-[1.8] tracking-[0.1em] text-faint">
            Warden on a phone answers held calls. Open this instance on a
            computer to change what an agent is allowed to do.
          </p>
        </Panel>
      </div>
    </>
  );
}

export function ErrorState({
  title,
  detail,
  onRetry,
}: {
  title: string;
  detail?: ReactNode;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="border border-stop/50 bg-stop/5 px-5 py-4 sm:flex sm:items-center sm:gap-4"
    >
      <div className="min-w-0 flex-1">
        <p className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-stop">
          {title}
        </p>
        {detail ? (
          <p className="mt-1.5 text-[13px] leading-6 text-mute text-pretty">
            {detail}
          </p>
        ) : null}
      </div>
      {onRetry ? (
        <Button
          variant="outline"
          size="sm"
          className="mt-3 shrink-0 sm:mt-0"
          onClick={onRetry}
        >
          <RotateCw size={13} strokeWidth={2.5} />
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function Skeleton({
  className,
  count = 1,
}: {
  className?: string;
  count?: number;
}) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className={cn("animate-pulse border border-line bg-inset", className)}
        />
      ))}
    </>
  );
}

// No width here: Tailwind orders conflicting utilities by stylesheet, so a baked-in
// `w-full` would silently beat a caller's `w-36`.
export const controlClass =
  "border border-edge bg-inset px-3 py-2 font-mono text-[12px] text-fg outline-none placeholder:text-faint focus:border-fg";

export const fieldClass = `w-full ${controlClass}`;
