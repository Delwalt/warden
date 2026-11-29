import { Suspense } from "react";
import { DesktopOnly } from "@/components/ui/console";
import { ConnectionsConsole } from "./connections-console";

export default function AppsPage() {
  return (
    <DesktopOnly what="Connecting an app">
      <Suspense>
        <ConnectionsConsole />
      </Suspense>
    </DesktopOnly>
  );
}
