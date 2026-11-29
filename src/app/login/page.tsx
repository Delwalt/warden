import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  DASHBOARD_SESSION_COOKIE,
  isDashboardSessionValid,
} from "@/auth/dashboard";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/console";
import { cn } from "@/lib/utils";

interface LoginPageProps {
  searchParams: Promise<{ error?: string }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const session = (await cookies()).get(DASHBOARD_SESSION_COOKIE)?.value;
  if (isDashboardSessionValid(session)) redirect("/dashboard/approvals");
  const error = (await searchParams).error;
  const hasInvalidPassword = error === "invalid-password";
  const isRateLimited = error === "try-later";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-ground px-5 py-12">
      <div className="w-full max-w-[380px]">
        <div className="grid grid-cols-[56px_minmax(0,1fr)] border border-line">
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

        <section className="border border-t-0 border-line">
          <div className="flex items-center gap-3 border-b border-line px-5 py-3.5">
            <span className="size-1.5 shrink-0 rotate-45 bg-fg" />
            <h1 className="whitespace-nowrap font-mono text-[9px] font-semibold uppercase tracking-[0.2em] text-fg">
              Sign in
            </h1>
            <span className="dotted h-[5px] min-w-3 flex-1" />
            <span className="whitespace-nowrap font-mono text-[9px] uppercase tracking-[0.14em] text-faint">
              One human
            </span>
          </div>

          <div className="px-5 py-5">
            <p className="text-[13px] leading-6 text-mute text-pretty">
              Enter the instance password to continue.
            </p>
            {hasInvalidPassword ? (
              <p
                role="alert"
                className="mt-4 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-stop"
              >
                Incorrect password.
              </p>
            ) : null}
            {isRateLimited ? (
              <p
                role="alert"
                className="mt-4 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-stop"
              >
                Too many attempts. Try again in 15 minutes.
              </p>
            ) : null}
            <form
              action="/api/auth/login"
              method="post"
              className="mt-5 grid gap-4"
            >
              <label className="grid gap-2">
                <span className="eyebrow">Instance password</span>
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  autoFocus
                  // Below 16px iOS Safari zooms on focus.
                  className={cn(fieldClass, "h-11 text-[16px]")}
                />
              </label>
              <Button className="w-full" size="lg">
                Sign in
              </Button>
            </form>
          </div>
        </section>

        <p className="mt-4 font-mono text-[9px] uppercase leading-[1.8] tracking-[0.12em] text-ghost">
          The single doorway between an agent and the services that hold
          credentials.
        </p>
      </div>
    </main>
  );
}
