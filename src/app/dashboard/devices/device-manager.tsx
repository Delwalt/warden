"use client";

import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ErrorState,
  PageHeader,
  SectionRule,
  Skeleton,
  StatusPill,
  fieldClass,
} from "@/components/ui/console";
import {
  defaultDeviceName,
  deviceHints,
  deviceKind,
  needsHomeScreenInstall,
} from "./platform";
import {
  type DeviceKind,
  type DevicePlatform,
  describeDevice,
} from "@/push/device-identity";
import { isStandaloneDisplay } from "./standalone";
import { InstallPrompt } from "./install-prompt";
import {
  DEVICE_ID_EVENT,
  postSubscription,
  subscribeThisBrowser,
  thisDeviceId,
} from "./push-client";
import { readDashboardData, writeDashboardData } from "../data-cache";

interface DeviceSummary {
  id: number;
  name: string;
  createdAt: string;
  revoked: boolean;
  revokedAt: string | null;
  revokedReason: "user" | "expired-subscription" | null;
  lastAcceptedAt: string | null;
  lastFailureAt: string | null;
  kind: DeviceKind | null;
  platform: DevicePlatform | null;
  model: string | null;
}

// Drawn, not imported: icon-set glyphs are built for 16px and go to mush at this size.
const DEVICE_ART: Record<DeviceKind, ReactNode> = {
  desktop: (
    <>
      <rect x="5" y="5" width="38" height="22" rx="2.5" />
      <path d="M5 22h38" />
      <path d="M21 27v6M17 33h14" />
    </>
  ),
  laptop: (
    <>
      <path d="M9.5 30V8a2.5 2.5 0 0 1 2.5-2.5h24A2.5 2.5 0 0 1 38.5 8v22" />
      <rect x="20.5" y="5.5" width="7" height="2" rx="1" fill="currentColor" />
      <path d="M4 30.5h40" strokeWidth="2.5" strokeLinecap="round" />
    </>
  ),
  tablet: (
    <>
      <rect x="13" y="4" width="22" height="31" rx="3" />
      <path d="M21 31.5h6" />
    </>
  ),
  phone: (
    <>
      <rect x="16.5" y="4" width="15" height="31" rx="3.5" />
      <rect x="21" y="7" width="6" height="1.6" rx="0.8" fill="currentColor" />
      <path d="M21.5 31.5h5" />
    </>
  ),
};

function DeviceIcon({ device }: { device: DeviceSummary }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 48 40"
      className="h-10 w-12 shrink-0 text-mute"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {DEVICE_ART[device.kind ?? deviceKind(device.name)]}
    </svg>
  );
}

function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

// Enrolled is not reachable: a failure newer than the last success proves it.
function unreachableSince(device: DeviceSummary): string | null {
  if (!device.lastFailureAt) return null;
  if (device.lastAcceptedAt && device.lastAcceptedAt >= device.lastFailureAt) {
    return null;
  }
  return device.lastFailureAt;
}

function revokedNote(device: DeviceSummary): string {
  const when = device.revokedAt ? formatTimestamp(device.revokedAt) : "earlier";
  return device.revokedReason === "expired-subscription"
    ? `Dropped ${when} — the push service stopped accepting this subscription. Enable approvals again on that phone to bring it back.`
    : `Revoked ${when} — you took this phone off the list. It receives nothing.`;
}

export function DeviceManager() {
  const cachedDevices = readDashboardData<DeviceSummary[]>("devices:list");
  const [devices, setDevices] = useState<DeviceSummary[]>(cachedDevices ?? []);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(!cachedDevices);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHomeScreenGate, setShowHomeScreenGate] = useState(false);
  const [thisDevice, setThisDevice] = useState<number | null>(null);

  useEffect(() => {
    setName(defaultDeviceName(navigator.userAgent, navigator.maxTouchPoints));
    // The model arrives later, and only from Chromium; never overwrite typing.
    let active = true;
    const generic = defaultDeviceName(
      navigator.userAgent,
      navigator.maxTouchPoints,
    );
    void deviceHints().then(({ model }) => {
      if (!active || !model) return;
      setName((current) =>
        current === generic
          ? defaultDeviceName(
              navigator.userAgent,
              navigator.maxTouchPoints,
              model,
            )
          : current,
      );
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const read = () => setThisDevice(thisDeviceId());
    read();
    window.addEventListener(DEVICE_ID_EVENT, read);
    return () => window.removeEventListener(DEVICE_ID_EVENT, read);
  }, []);

  async function loadDevices(): Promise<void> {
    const response = await fetch("/api/devices", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load enrolled devices.");
    const body = (await response.json()) as { devices: DeviceSummary[] };
    setDevices(body.devices);
    writeDashboardData("devices:list", body.devices);
    setLoadFailed(false);
  }

  const reload = useCallback(() => {
    if (!readDashboardData("devices:list")) setLoading(true);
    void loadDevices()
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(reload, [reload]);

  const active = devices.filter((device) => !device.revoked);
  const inactive = devices.filter((device) => device.revoked);

  async function enable(): Promise<void> {
    setError(null);

    if (needsHomeScreenInstall(navigator.userAgent, isStandaloneDisplay())) {
      setShowHomeScreenGate(true);
      return;
    }
    setShowHomeScreenGate(false);

    setBusy(true);
    try {
      const subscription = await subscribeThisBrowser();
      // A name marks a deliberate enrolment, which may bring back a revoked phone.
      const result = await postSubscription(
        subscription,
        name.trim() ||
          defaultDeviceName(navigator.userAgent, navigator.maxTouchPoints),
      );
      if (result !== "saved") throw new Error("Could not enable approvals.");
      setThisDevice(thisDeviceId());
      await loadDevices();
    } catch (caught) {
      // Read permission after failing, not before: some environments report `denied`
      // for a permission that would in fact be granted.
      const blocked =
        typeof Notification !== "undefined" &&
        Notification.permission === "denied";
      setError(
        blocked
          ? "This browser is blocking Warden's notifications. Allow them for this site in browser settings, then enrol again — nothing here can grant it."
          : caught instanceof Error
            ? caught.message
            : "Could not enable approvals on this device.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: number): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/devices/${id}`, {
        method: "DELETE",
      });
      if (!response.ok) throw new Error("Could not revoke device.");
      await loadDevices();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not revoke device.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Warden · answering"
        title="Approval devices"
        blurb="Phones allowed to answer held calls. Revoke one immediately if it is lost."
        aside={
          <StatusPill tone={active.length ? "pass" : "hold"}>
            {active.length
              ? `${active.length} can answer`
              : "Nobody can answer"}
          </StatusPill>
        }
      />

      {error ? (
        <div className="mb-6">
          <ErrorState title={error} onRetry={() => setError(null)} />
        </div>
      ) : null}

      <div className="-mx-5 border-t border-line">
        <InstallPrompt />
        <SectionRule label="Enable this device" />
        <div className="px-5 py-4">
          {showHomeScreenGate ? (
            <p
              role="alert"
              className="border-l-2 border-l-hold bg-hold/5 px-4 py-3 text-[13px] leading-6 text-hold text-pretty"
            >
              Safari requires Warden on your Home Screen. Install it, open it
              there, then try again.
            </p>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row">
              <label className="flex-1">
                <span className="sr-only">Device name</span>
                <input
                  className={fieldClass}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={100}
                  placeholder="e.g. Work iPhone"
                />
              </label>
              <Button disabled={busy} onClick={() => void enable()}>
                {busy ? "Enabling…" : "Enable approvals"}
              </Button>
            </div>
          )}
        </div>

        <SectionRule
          label="Can answer"
          meta={active.length ? `${active.length} ACTIVE` : "NONE"}
        />
        {loading ? (
          <div className="grid gap-px p-5">
            <Skeleton className="h-14" count={2} />
          </div>
        ) : loadFailed ? (
          <div className="p-5">
            <ErrorState
              title="Could not load devices."
              detail="Devices already enrolled are unaffected."
              onRetry={reload}
            />
          </div>
        ) : active.length === 0 ? (
          <p className="px-5 py-7 font-mono text-[10px] tracking-[0.1em] uppercase text-faint">
            No device can answer yet.
          </p>
        ) : (
          active.map((device) => {
            const failingSince = unreachableSince(device);
            return (
              <div
                key={device.id}
                className="flex flex-wrap items-center justify-between gap-4 border-b border-row px-5 py-3.5"
              >
                <div className="flex min-w-0 items-center gap-4">
                  <DeviceIcon device={device} />
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-[15px] tracking-[-0.015em] text-fg">
                      <span className="truncate">{device.name}</span>
                      {device.id === thisDevice ? (
                        <StatusPill tone="pass" className="shrink-0">
                          This device
                        </StatusPill>
                      ) : null}
                    </p>
                    {failingSince ? (
                      <p className="mt-1 max-w-[52ch] text-[12px] leading-5 text-hold text-pretty">
                        Unreachable since {formatTimestamp(failingSince)}. Open
                        Warden on that phone or revoke it.
                      </p>
                    ) : (
                      <p className="font-mono text-[9.5px] tracking-[0.06em] uppercase text-faint">
                        {describeDevice(device) ? (
                          <>
                            <span className="text-dim">
                              {describeDevice(device)}
                            </span>
                            {" · "}
                          </>
                        ) : null}
                        <time dateTime={device.createdAt}>
                          Enrolled {formatTimestamp(device.createdAt)}
                        </time>
                      </p>
                    )}
                  </div>
                </div>
                <Button
                  variant="deny"
                  size="sm"
                  disabled={busy}
                  onClick={() => void revoke(device.id)}
                >
                  Revoke
                </Button>
              </div>
            );
          })
        )}

        {inactive.length > 0 ? (
          <details className="border-t border-line">
            <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4 font-mono text-[9px] tracking-[0.14em] uppercase text-mute hover:bg-hover [&::-webkit-details-marker]:hidden">
              <span>No longer receiving</span>
              <span>{inactive.length} hidden · expand</span>
            </summary>
            {inactive.map((device) => (
              <div
                key={device.id}
                className="border-t border-row px-5 py-3.5 opacity-70"
              >
                <p className="flex items-center gap-4 text-[14px] tracking-[-0.015em] text-dim">
                  <DeviceIcon device={device} />
                  <span className="truncate line-through decoration-faint">
                    {device.name}
                  </span>
                  {device.id === thisDevice ? (
                    <StatusPill tone="hold" className="shrink-0">
                      This device
                    </StatusPill>
                  ) : null}
                </p>
                <p className="mt-1 max-w-[58ch] text-[12px] leading-5 text-faint text-pretty">
                  {revokedNote(device)}
                </p>
              </div>
            ))}
          </details>
        ) : null}
      </div>
    </>
  );
}
