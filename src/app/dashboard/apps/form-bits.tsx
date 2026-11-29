export function FieldError({ message }: { message?: string }) {
  return message ? (
    <p role="alert" className="mt-1.5 text-[12px] text-stop">
      {message}
    </p>
  ) : null;
}

export function Label({ children, hint }: { children: string; hint?: string }) {
  return (
    <span className="mb-1.5 flex items-baseline justify-between gap-3">
      <span className="font-mono text-[9px] tracking-[0.14em] text-dim uppercase">
        {children}
      </span>
      {hint ? (
        <span className="font-mono text-[9px] tracking-[0.06em] text-faint">
          {hint}
        </span>
      ) : null}
    </span>
  );
}
