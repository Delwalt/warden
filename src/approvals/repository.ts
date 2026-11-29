import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { agents, approvals } from "@/db/schema";
import { openDatabase } from "@/db/client";
import { decrypt, encrypt } from "@/lib/crypto";
import {
  approvalExpiresAt,
  approvalWindowMs,
  isApprovalExpired,
} from "./expiry";

export type ApprovalStatus = "pending" | "approved" | "denied";
export type ApprovalViewStatus = ApprovalStatus | "expired";

export interface ApprovalView {
  id: number;
  agentName: string;
  tool: string;
  parameters: Record<string, unknown>;
  status: ApprovalViewStatus;
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
  reason?: string;
  app?: string;
  /** Recorded at hold time, so renaming the connection later does not rewrite past requests. */
  connectionName?: string;
  account?: string;
  rule?: string;
}

export interface ApprovalLists {
  pending: ApprovalView[];
  history: ApprovalView[];
}

export type ApprovalResolution =
  | { status: "approved" }
  | { status: "denied"; reason?: string };

type ApprovalDatabase = ReturnType<typeof openDatabase>["database"];

type StoredApprovalValue = Record<string, unknown> | string;

function seal(value: Record<string, unknown>): string {
  return encrypt(JSON.stringify(value));
}

function unseal(value: StoredApprovalValue): Record<string, unknown> {
  if (typeof value !== "string") return value;
  const parsed: unknown = JSON.parse(decrypt(value));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid encrypted approval payload");
  }
  return parsed as Record<string, unknown>;
}

function requestDetails(value: Record<string, unknown>): {
  tool: string;
  parameters: Record<string, unknown>;
  app?: string;
  connectionName?: string;
  account?: string;
  rule?: string;
} {
  const tool = typeof value.tool === "string" ? value.tool : "Unknown tool";
  const parameters = value.arguments;

  return {
    tool,
    parameters:
      parameters !== null &&
      typeof parameters === "object" &&
      !Array.isArray(parameters)
        ? (parameters as Record<string, unknown>)
        : {},
    ...(typeof value.app === "string" ? { app: value.app } : {}),
    ...(typeof value.connectionName === "string"
      ? { connectionName: value.connectionName }
      : {}),
    ...(typeof value.account === "string" ? { account: value.account } : {}),
    ...(typeof value.rule === "string" ? { rule: value.rule } : {}),
  };
}

function toView(row: {
  id: number;
  agentName: string;
  status: ApprovalStatus;
  requestDetails: StoredApprovalValue;
  createdAt: Date;
  resolvedAt: Date | null;
  denialReason: string | null;
}): ApprovalView {
  const details = requestDetails(unseal(row.requestDetails));
  return {
    id: row.id,
    agentName: row.agentName,
    tool: details.tool,
    parameters: details.parameters,
    ...(details.app ? { app: details.app } : {}),
    ...(details.connectionName
      ? { connectionName: details.connectionName }
      : {}),
    ...(details.account ? { account: details.account } : {}),
    ...(details.rule ? { rule: details.rule } : {}),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    expiresAt: approvalExpiresAt(row.createdAt).toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    ...(row.status === "denied" && row.denialReason
      ? { reason: row.denialReason }
      : {}),
  };
}

// Expired rows stay `pending` in the table, so the list is where they stop looking answerable.
function withExpiry(view: ApprovalView, now: Date): ApprovalView {
  return view.status === "pending" &&
    isApprovalExpired(new Date(view.createdAt), now)
    ? { ...view, status: "expired" }
    : view;
}

export function listApprovals(
  database: ApprovalDatabase,
  now: Date = new Date(),
): ApprovalLists {
  const rows = database
    .select({
      id: approvals.id,
      agentName: agents.name,
      status: approvals.status,
      requestDetails: approvals.requestDetails,
      createdAt: approvals.createdAt,
      resolvedAt: approvals.resolvedAt,
      denialReason: approvals.denialReason,
    })
    .from(approvals)
    .innerJoin(agents, eq(approvals.agentId, agents.id))
    .orderBy(desc(approvals.createdAt), desc(approvals.id))
    .all()
    .map((row) => withExpiry(toView(row), now));

  return {
    pending: rows.filter((approval) => approval.status === "pending"),
    history: rows.filter((approval) => approval.status !== "pending"),
  };
}

export type ApprovalCollection =
  | { status: "pending" }
  | { status: "approved"; result: Record<string, unknown> | null }
  | { status: "denied"; reason?: string };

export function getApprovalStatus(
  database: ApprovalDatabase,
  id: number,
): ApprovalCollection | null {
  const approval = database
    .select({
      status: approvals.status,
      denialReason: approvals.denialReason,
      result: approvals.result,
    })
    .from(approvals)
    .where(eq(approvals.id, id))
    .get();

  if (!approval) return null;
  if (approval.status === "denied") {
    return {
      status: "denied",
      ...(approval.denialReason ? { reason: approval.denialReason } : {}),
    };
  }
  if (approval.status === "approved") {
    return {
      status: "approved",
      result: approval.result === null ? null : unseal(approval.result),
    };
  }
  return { status: "pending" };
}

// The approve route executes exactly this; nothing on the approve request can override it.
export interface ReviewedCall {
  tool: string;
  arguments: Record<string, unknown>;
}

export type ApprovalClaim =
  | { status: "claimed"; agentId: number; call: ReviewedCall }
  | { status: "not_found" }
  | { status: "already_resolved" };

function reviewedCall(requestDetails: Record<string, unknown>): ReviewedCall {
  const tool =
    typeof requestDetails.tool === "string" ? requestDetails.tool : "";
  const args = requestDetails.arguments;
  return {
    tool,
    arguments:
      args !== null && typeof args === "object" && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : {},
  };
}

export interface PendingApproval {
  agentId: number;
  call: ReviewedCall;
  createdAt: Date;
}

/** Revalidation must happen before the claim: the claim marks the row approved for good. */
export function getPendingApproval(
  database: ApprovalDatabase,
  id: number,
): PendingApproval | null {
  const row = database
    .select({
      agentId: approvals.agentId,
      status: approvals.status,
      requestDetails: approvals.requestDetails,
      createdAt: approvals.createdAt,
    })
    .from(approvals)
    .where(eq(approvals.id, id))
    .get();

  if (!row || row.status !== "pending") return null;
  return {
    agentId: row.agentId,
    call: reviewedCall(unseal(row.requestDetails)),
    createdAt: row.createdAt,
  };
}

/** One conditional UPDATE, so only the first caller wins and one approval runs exactly once. */
export function claimApprovalForExecution(
  database: ApprovalDatabase,
  id: number,
  claimedAt = new Date(),
): ApprovalClaim {
  const claimed = database
    .update(approvals)
    .set({ status: "approved", resolvedAt: claimedAt, consumedAt: claimedAt })
    .where(
      and(
        eq(approvals.id, id),
        eq(approvals.status, "pending"),
        isNull(approvals.consumedAt),
      ),
    )
    .returning({
      agentId: approvals.agentId,
      requestDetails: approvals.requestDetails,
    })
    .get();

  if (claimed) {
    return {
      status: "claimed",
      agentId: claimed.agentId,
      call: reviewedCall(unseal(claimed.requestDetails)),
    };
  }

  const exists = database
    .select({ id: approvals.id })
    .from(approvals)
    .where(eq(approvals.id, id))
    .get();
  return exists ? { status: "already_resolved" } : { status: "not_found" };
}

export function storeApprovalResult(
  database: ApprovalDatabase,
  id: number,
  result: Record<string, unknown>,
): void {
  database
    .update(approvals)
    .set({ result: seal(result) })
    .where(eq(approvals.id, id))
    .run();
}

export function createPendingApproval(
  database: ApprovalDatabase,
  input: {
    agentId: number;
    requestDetails: Record<string, unknown>;
    createdAt: Date;
  },
): { id: number } {
  return database
    .insert(approvals)
    .values({
      agentId: input.agentId,
      status: "pending",
      requestDetails: seal(input.requestDetails),
      createdAt: input.createdAt,
    })
    .returning({ id: approvals.id })
    .get();
}

export function resolveApproval(
  database: ApprovalDatabase,
  id: number,
  resolution: ApprovalResolution,
  resolvedAt = new Date(),
): "resolved" | "not_found" | "already_resolved" {
  const result = database
    .update(approvals)
    .set({
      status: resolution.status,
      resolvedAt,
      denialReason:
        resolution.status === "denied" ? (resolution.reason ?? null) : null,
    })
    .where(and(eq(approvals.id, id), eq(approvals.status, "pending")))
    .run();

  if (result.changes > 0) return "resolved";

  const exists = database
    .select({ id: approvals.id })
    .from(approvals)
    .where(eq(approvals.id, id))
    .get();
  return exists ? "already_resolved" : "not_found";
}

// Arguments compared by value, not by key order: an agent that rebuilds the
// same object in a different order is still asking for the same call.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
    )
    .join(",")}}`;
}

export interface ReusableApproval {
  id: number;
  status: ApprovalStatus;
  createdAt: Date;
}

/**
 * Agents re-call held tools, so an identical call picks up its uncollected approval instead
 * of pinging every device again. Once collected, the same call is a new decision.
 */
export function findReusableApproval(
  database: ApprovalDatabase,
  agentId: number,
  call: ReviewedCall,
  now: Date,
): ReusableApproval | null {
  const rows = database
    .select({
      id: approvals.id,
      status: approvals.status,
      requestDetails: approvals.requestDetails,
      createdAt: approvals.createdAt,
    })
    .from(approvals)
    .where(
      and(
        eq(approvals.agentId, agentId),
        isNull(approvals.collectedAt),
        gt(approvals.createdAt, new Date(now.getTime() - approvalWindowMs())),
      ),
    )
    .orderBy(desc(approvals.id))
    .all();

  const wanted = canonical(call.arguments);
  for (const row of rows) {
    const stored = reviewedCall(unseal(row.requestDetails));
    if (stored.tool === call.tool && canonical(stored.arguments) === wanted) {
      return { id: row.id, status: row.status, createdAt: row.createdAt };
    }
  }
  return null;
}

/** One of this agent's approvals, or null — someone else's is indistinguishable from none. */
export function getAgentApproval(
  database: ApprovalDatabase,
  agentId: number,
  id: number,
): { call: ReviewedCall; app?: string; createdAt: Date } | null {
  const row = database
    .select({
      agentId: approvals.agentId,
      requestDetails: approvals.requestDetails,
      createdAt: approvals.createdAt,
    })
    .from(approvals)
    .where(eq(approvals.id, id))
    .get();
  if (!row || row.agentId !== agentId) return null;
  const details = unseal(row.requestDetails);
  return {
    call: reviewedCall(details),
    ...(typeof details.app === "string" ? { app: details.app } : {}),
    createdAt: row.createdAt,
  };
}

/** An approved row whose result is not stored yet is still running, not finished. */
export function isFinalCollection(collection: ApprovalCollection): boolean {
  return (
    collection.status === "denied" ||
    (collection.status === "approved" && collection.result !== null)
  );
}

export function markApprovalCollected(
  database: ApprovalDatabase,
  id: number,
  collectedAt = new Date(),
): void {
  database
    .update(approvals)
    .set({ collectedAt })
    .where(and(eq(approvals.id, id), isNull(approvals.collectedAt)))
    .run();
}

/**
 * The connection is going away or now signs in as someone else, so its requests can't be
 * answered as asked. `tools` catches held calls that name only the app and tool.
 */
export function denyPendingForConnection(
  database: ApprovalDatabase,
  connection: { slug: string; tools: readonly string[] },
  reason: string,
  resolvedAt = new Date(),
): number {
  const tools = new Set(connection.tools);
  const pending = database
    .select({ id: approvals.id, requestDetails: approvals.requestDetails })
    .from(approvals)
    .where(eq(approvals.status, "pending"))
    .all();
  let denied = 0;
  for (const row of pending) {
    const details = unseal(row.requestDetails);
    const held =
      typeof details.connection === "string"
        ? details.connection === connection.slug
        : tools.has(reviewedCall(details).tool);
    if (!held) continue;
    if (
      resolveApproval(
        database,
        row.id,
        { status: "denied", reason },
        resolvedAt,
      ) === "resolved"
    )
      denied++;
  }
  return denied;
}
