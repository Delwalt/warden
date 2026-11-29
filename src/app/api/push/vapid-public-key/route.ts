import { getVapidPublicKey } from "@/push/config";

// No auth guard: the VAPID public key is handed to every subscribing browser by design.
export function GET(): Response {
  const publicKey = getVapidPublicKey();
  if (!publicKey) {
    return Response.json(
      { error: "Web push is not configured." },
      { status: 503 },
    );
  }
  return Response.json({ publicKey });
}
