import * as React from "react";
import { cn } from "@/lib/utils";

const BASE =
  "inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap font-mono font-bold uppercase tracking-[0.14em] transition-[filter,background-color,border-color,color,transform] outline-none focus-visible:ring-2 focus-visible:ring-fg/40 active:translate-y-px active:brightness-90 disabled:pointer-events-none disabled:translate-y-0 disabled:opacity-40";

const VARIANT = {
  default: "notch bg-accent text-on-accent hover:brightness-110",
  outline: "border border-edge text-dim hover:border-fg hover:text-fg",
  approve: "bg-pass text-on-pass hover:brightness-110",
  deny: "border border-stop text-stop hover:bg-stop hover:text-ground",
  ghost: "text-mute hover:bg-hover hover:text-fg",
} as const;

const SIZE = {
  default: "h-9 px-4 text-[9.5px]",
  sm: "h-8 px-3 text-[9px]",
  lg: "h-11 px-6 text-[11px]",
} as const;

interface ButtonStyle {
  variant?: keyof typeof VARIANT | null;
  size?: keyof typeof SIZE | null;
  className?: string;
}

export function buttonClass({ variant, size, className }: ButtonStyle = {}) {
  return cn(
    BASE,
    VARIANT[variant ?? "default"],
    SIZE[size ?? "default"],
    className,
  );
}

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  Omit<ButtonStyle, "className">;

export function Button({ className, variant, size, ...props }: ButtonProps) {
  return (
    <button className={buttonClass({ variant, size, className })} {...props} />
  );
}

export function ButtonLink({
  className,
  variant,
  size,
  children,
  ...props
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & ButtonStyle) {
  return (
    <a className={buttonClass({ variant, size, className })} {...props}>
      {children}
    </a>
  );
}
