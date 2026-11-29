import { DesktopOnly } from "@/components/ui/console";
import { ApiKeyManager } from "./api-key-manager";

export default function ApiKeysPage() {
  return (
    <DesktopOnly what="Issuing an agent key">
      <ApiKeyManager />
    </DesktopOnly>
  );
}
