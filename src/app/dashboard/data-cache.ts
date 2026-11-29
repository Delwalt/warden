// Client pages remount between routes; this stops them flashing a skeleton.
const dashboardData = new Map<string, unknown>();

export function readDashboardData<T>(key: string): T | undefined {
  // Never read on the server: this process-wide map must not cross requests or users.
  if (typeof window === "undefined") return undefined;
  return dashboardData.get(key) as T | undefined;
}

export function writeDashboardData<T>(key: string, value: T): void {
  if (typeof window === "undefined") return;
  dashboardData.set(key, value);
}
