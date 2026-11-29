import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  DASHBOARD_SESSION_COOKIE,
  isDashboardSessionValid,
} from "@/auth/dashboard";
import { ConsoleShell } from "./console-shell";

export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const session = (await cookies()).get(DASHBOARD_SESSION_COOKIE)?.value;
  if (!isDashboardSessionValid(session)) redirect("/login");

  return <ConsoleShell>{children}</ConsoleShell>;
}
