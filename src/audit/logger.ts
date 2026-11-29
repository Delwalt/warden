import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { auditLogs } from "../db/schema";
import type * as schema from "../db/schema";

export const REDACTED_VALUE = "[REDACTED]";

const sensitiveKeys = new Set([
  "body",
  "content",
  "emailbody",
  "message",
  "messagecontent",
  "raw",
  "password",
  "passphrase",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "apikey",
  "authorization",
  "auth",
  "clientsecret",
  "secret",
  "cookie",
  "setcookie",
  "privatekey",
  "credential",
]);

type AuditDatabase = BetterSQLite3Database<typeof schema>;

export interface AuditEntry {
  agentId: number;
  tool: string;
  params: Record<string, unknown>;
  sensitive?: readonly string[];
  outcome: string;
  policyContext: Record<string, unknown>;
  timestamp: Date;
}

/** An attachment sent as a file parameter: the ledger keeps what it was, never its bytes. */
function fileSummary(value: object): unknown {
  const file = value as Record<string, unknown>;
  if (
    typeof file.name !== "string" ||
    typeof file.mimeType !== "string" ||
    typeof file.data !== "string"
  )
    return null;
  return {
    name: file.name,
    mimeType: file.mimeType,
    size: Buffer.byteLength(file.data, "base64"),
  };
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value === null || typeof value !== "object") return value;
  const file = fileSummary(value);
  if (file) return file;

  return Object.fromEntries(
    Object.entries(value).map(([key, nestedValue]) => [
      key,
      sensitiveKeys.has(key.replaceAll(/[^a-z0-9]/giu, "").toLowerCase())
        ? REDACTED_VALUE
        : redactValue(nestedValue),
    ]),
  );
}

export function redactParams(
  params: Record<string, unknown>,
  sensitive: readonly string[] = [],
): Record<string, unknown> {
  const redacted = redactValue(params) as Record<string, unknown>;
  for (const name of sensitive)
    if (name in redacted) redacted[name] = REDACTED_VALUE;
  return redacted;
}

export function log(database: AuditDatabase, entry: AuditEntry): void {
  database
    .insert(auditLogs)
    .values({
      agentId: entry.agentId,
      tool: entry.tool,
      paramsRedacted: redactParams(entry.params, entry.sensitive),
      outcome: entry.outcome,
      // Provider failure text is redacted like arguments, so no credential reaches the ledger.
      policyContext: redactParams(entry.policyContext),
      timestamp: entry.timestamp,
    })
    .run();
}
