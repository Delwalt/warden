import { afterEach, describe, expect, it, vi } from "vitest";
import { registerServiceWorker } from "./register";

// The registration is silent when it fails, and it takes push notifications and
// the offline page down with it — so the one thing worth a test is that it
// happens at all, on both sides of the load event.

function withDocument(readyState: DocumentReadyState) {
  const register = vi.fn().mockResolvedValue(undefined);
  const listeners: Record<string, () => void> = {};
  vi.stubGlobal("navigator", { serviceWorker: { register } });
  vi.stubGlobal("document", { readyState });
  vi.stubGlobal("window", {
    addEventListener: (type: string, handler: () => void) => {
      listeners[type] = handler;
    },
  });
  return { register, listeners };
}

describe("service worker registration", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("registers immediately when the page has already loaded", () => {
    // The effect this runs from routinely fires after `load`. Waiting for an
    // event that has been and gone is how a worker never registers.
    const { register } = withDocument("complete");

    registerServiceWorker();

    expect(register).toHaveBeenCalledWith("/sw.js");
  });

  it("does not take the page down when the browser refuses to register", () => {
    // Private windows throw here rather than rejecting, and the console is
    // perfectly usable without a worker.
    vi.stubGlobal("navigator", {
      serviceWorker: {
        register: () => {
          throw new Error("refused");
        },
      },
    });
    vi.stubGlobal("document", { readyState: "complete" });
    vi.stubGlobal("window", { addEventListener: () => {} });
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => registerServiceWorker()).not.toThrow();
  });

  it("waits for load when the page is still loading", () => {
    const { register, listeners } = withDocument("loading");

    registerServiceWorker();
    expect(register).not.toHaveBeenCalled();

    listeners.load?.();
    expect(register).toHaveBeenCalledWith("/sw.js");
  });
});
