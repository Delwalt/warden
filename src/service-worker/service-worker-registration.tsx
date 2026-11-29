"use client";

import { useEffect } from "react";
import { registerServiceWorker } from "./register";

export function ServiceWorkerRegistration(): null {
  useEffect(() => {
    registerServiceWorker();
  }, []);

  return null;
}
