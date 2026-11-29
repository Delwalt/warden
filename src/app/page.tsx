import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  DASHBOARD_SESSION_COOKIE,
  isDashboardSessionValid,
} from "@/auth/dashboard";

export default async function Home() {
  const session = (await cookies()).get(DASHBOARD_SESSION_COOKIE)?.value;
  if (isDashboardSessionValid(session)) {
    redirect("/dashboard/approvals");
  } else {
    redirect("/login");
  }
}
