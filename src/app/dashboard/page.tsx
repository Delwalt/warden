import { redirect } from "next/navigation";

// Kept because bookmarks and the manifest's start_url point here.
export default function DashboardPage() {
  redirect("/dashboard/approvals");
}
