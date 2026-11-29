// Waits for `load` only if it has not fired: hydration often lands after it,
// and a late listener never fires, so the worker would silently never register.
export function registerServiceWorker(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

  // Some browsers throw outright in private windows; the console works without a worker.
  const register = () => {
    try {
      void navigator.serviceWorker
        .register("/sw.js")
        .catch((error: unknown) => {
          console.error("Service worker registration failed:", error);
        });
    } catch (error) {
      console.error("Service worker registration failed:", error);
    }
  };

  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
