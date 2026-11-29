import type { ConnectionView } from "@/connections/runtime";

export function connectionState(connection: ConnectionView): {
  tone: "pass" | "hold" | "mute";
  label: string;
} {
  if (connection.status === "not-required")
    return { tone: "pass", label: "No sign-in needed" };
  if (connection.status === "disconnected")
    return { tone: "mute", label: "Not signed in" };
  if (connection.reconnectReason) return { tone: "hold", label: "Reconnect" };
  return { tone: "pass", label: "Connected" };
}
