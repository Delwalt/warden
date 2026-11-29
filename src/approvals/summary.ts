// Deliberately generic: connectors are JSON definitions on disk, so per-tool phrasing would
// leave a new app with no summary. Degrades to the tool name when nothing is recognised.

export interface CallSummary {
  app: string;
  action: string;
  target: string | null;
  /** Identifying arguments first. */
  facts: { label: string; value: string }[];
}

// First match wins; anything else still shows up in `facts`.
const TARGET_KEYS = [
  "to",
  "channel",
  "path",
  "file",
  "subject",
  "title",
  "summary",
  "name",
  "query",
  "q",
  "url",
  "id",
  "index",
  "app",
];

const LEAD_KEYS = [
  "app",
  "owner",
  "repo",
  "path",
  "to",
  "channel",
  "subject",
  "title",
  "branch",
  "message",
];

const MAX_VALUE = 160;

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function text(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return JSON.stringify(value);
}

function truncate(value: string): string {
  return value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE - 1)}…` : value;
}

/** `gitea_create_pull` → app `gitea`, action `Create pull`. */
export function splitToolName(tool: string): { app: string; action: string } {
  const [app, ...rest] = tool.split("_");
  if (!app) return { app: "", action: tool };
  return {
    app,
    action: rest.length ? titleCase(rest.join(" ")) : titleCase(app),
  };
}

function targetOf(params: Record<string, unknown>): string | null {
  const owner = typeof params.owner === "string" ? params.owner : null;
  const repo = typeof params.repo === "string" ? params.repo : null;
  // A repository is two arguments that only mean something together.
  if (owner && repo) {
    const path = typeof params.path === "string" ? params.path : null;
    return path ? `${owner}/${repo} · ${path}` : `${owner}/${repo}`;
  }
  for (const key of TARGET_KEYS) {
    const value = params[key];
    if (typeof value === "string" && value.trim()) return truncate(value);
    if (typeof value === "number") return String(value);
  }
  return null;
}

export function summarizeCall(
  tool: string,
  params: Record<string, unknown>,
): CallSummary {
  const { app, action } = splitToolName(tool);
  const keys = Object.keys(params);
  const ordered = [
    ...LEAD_KEYS.filter((key) => keys.includes(key)),
    ...keys.filter((key) => !LEAD_KEYS.includes(key)),
  ];

  return {
    app,
    action,
    target: targetOf(params),
    facts: ordered.map((key) => ({
      label: key.replace(/[_-]/g, " "),
      value: truncate(text(params[key])),
    })),
  };
}

export function noticeLine(
  tool: string,
  params: Record<string, unknown>,
): string {
  const { action, target } = summarizeCall(tool, params);
  return target ? `${action} · ${target}` : action;
}
