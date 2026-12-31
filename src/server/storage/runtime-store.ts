import type { ActionPolicyDecision } from "../../core/action-policy.ts";
import type { CredentialProfile } from "../../core/types.ts";

export const DEFAULT_RUN_LIMIT = 5_000;

export type RunLogCaller = "http" | "mcp" | "web";

/**
 * One recent action run shown by the local runtime.
 */
export interface RunLog {
  id: string;
  remoteExecutionId?: string;
  service: string;
  actionId: string;
  caller: RunLogCaller;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  ok: boolean;
  connectionId?: string;
  connectionProfile?: CredentialProfile;
  runtimeTokenId?: string;
  /** Isolation scope of the token that made the run; absent for operator and unscoped runs. */
  scope?: string;
  policy?: ActionPolicyDecision;
  inputSummary?: unknown;
  outputSummary?: unknown;
  errorCode?: string;
  errorMessage?: string;
}

export interface RunLogListInput {
  limit?: number;
  cursor?: string;
  service?: string;
  actionId?: string;
  caller?: RunLogCaller;
  ok?: boolean;
  /** Only runs of this scope; omit for every run (operator view). */
  scope?: string;
}

export interface RunLogPage {
  items: RunLog[];
  nextCursor?: string;
}

/** A local calendar date and its half-open UTC interval, including on daylight saving changes. */
export interface RunLogDay {
  date: string;
  start: string;
  end: string;
}

export interface RunLogStatsInput {
  days: RunLogDay[];
  scope?: string;
}

export interface RunLogStats {
  dates: string[];
  retentionLimit: number;
  /** Newest run first, so the first occurrence of each service gives its recency. */
  buckets: {
    date: string;
    service: string;
    total: number;
    failed: number;
    durationMs: number;
  }[];
}

export interface RunLogWriteResult {
  retentionApplied: boolean;
}

export interface RunLogCursor {
  startedAt: string;
  id: string;
}

export function encodeRunLogCursor(run: RunLog): string {
  return encodeURIComponent(JSON.stringify({ startedAt: run.startedAt, id: run.id } satisfies RunLogCursor));
}

export function decodeRunLogCursor(cursor: string | undefined): RunLogCursor | undefined {
  if (cursor === undefined || cursor === "") {
    return undefined;
  }

  const value = JSON.parse(decodeURIComponent(cursor)) as Partial<RunLogCursor>;
  if (typeof value.startedAt !== "string" || typeof value.id !== "string") {
    throw new Error("Invalid run log cursor.");
  }

  return {
    startedAt: value.startedAt,
    id: value.id,
  };
}

/**
 * Storage contract for recent action run logs.
 */
export interface IRunLogStore {
  add(run: RunLog): Promise<RunLogWriteResult>;
  get(id: string): Promise<RunLog | undefined>;
  list(input?: RunLogListInput): Promise<RunLogPage>;
  stats(input: RunLogStatsInput): Promise<RunLogStats>;
  /** Delete every run recorded for the scope, for example when a tenant is offboarded. Returns the count removed. */
  deleteByScope(scope: string): Promise<number>;
}
