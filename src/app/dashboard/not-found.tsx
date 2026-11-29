import Link from "next/link";
import { EmptyState } from "@/components/ui/console";

export default function DashboardNotFound() {
  return (
    <EmptyState title="There is no such screen.">
      Nothing was changed getting here.{" "}
      <Link
        href="/dashboard/approvals"
        className="text-dim underline underline-offset-4 hover:text-fg"
      >
        Back to approvals
      </Link>
    </EmptyState>
  );
}
