import type { IRunLogStore, RunLog, RunLogCaller, RunLogListInput } from "../storage/runtime-store.ts";

/** Outcome status carried by every exported audit record. */
export type AuditExportStatus = "success" | "error";

/**
 * Hub-consumable audit record. Field names are snake_case so the Hub can
 * consume them without translation. Every record carries run_id, trace_id,
 * action, and status. Only explicitly picked safe fields are exported: the
 * record never embeds credentials, token responses, or raw summaries, so
 * access and refresh tokens cannot leak through the export.
 */
export interface AuditExportRecord {
  run_id: string;
  trace_id: string;
  action: string;
  status: AuditExportStatus;
  service: string;
  ok: boolean;
  caller: RunLogCaller;
  connectionId?: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
}

/** Filters for an incremental audit export page. Mirrors the run log query. */
export interface AuditExportInput {
  limit?: number;
  cursor?: string;
  service?: string;
  actionId?: string;
  caller?: RunLogCaller;
  ok?: boolean;
  since?: string;
}

/** One Hub-consumable page: mapped records plus the opaque resume cursor. */
export interface AuditExportPage {
  records: AuditExportRecord[];
  nextCursor?: string;
}

const defaultExportLimit = 100;
const maxExportLimit = 500;

/**
 * Map a run log to its Hub-consumable export record.
 *
 * Missing caller-provided ids fall back to the execution id so run_id and
 * trace_id are always present: run_id uses runId ?? id, trace_id uses
 * traceId ?? runId ?? id.
 */
export function toAuditExportRecord(run: RunLog): AuditExportRecord {
  const runId = run.runId ?? run.id;
  const traceId = run.traceId ?? run.runId ?? run.id;
  const record: AuditExportRecord = {
    run_id: runId,
    trace_id: traceId,
    action: run.actionId,
    status: run.ok ? "success" : "error",
    service: run.service,
    ok: run.ok,
    caller: run.caller,
    connectionId: run.connectionId,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    durationMs: run.durationMs,
    errorCode: run.errorCode,
    errorMessage: run.errorMessage,
  };
  return record;
}

function readExportLimit(input: AuditExportInput): number {
  const limit = input.limit ?? defaultExportLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxExportLimit) {
    throw new Error(`limit must be an integer between 1 and ${maxExportLimit}.`);
  }
  return limit;
}

/**
 * Export one page of audit records for Hub ingestion. Pagination is
 * incremental and resumable: pass the returned nextCursor back as cursor
 * until it is undefined. The store cursor is passed through untouched, so
 * ordering and resume semantics match the underlying run log.
 */
export async function listAuditExport(store: IRunLogStore, input: AuditExportInput = {}): Promise<AuditExportPage> {
  const listInput: RunLogListInput = { limit: readExportLimit(input) };
  if (input.cursor !== undefined) listInput.cursor = input.cursor;
  if (input.service !== undefined) listInput.service = input.service;
  if (input.actionId !== undefined) listInput.actionId = input.actionId;
  if (input.caller !== undefined) listInput.caller = input.caller;
  if (input.ok !== undefined) listInput.ok = input.ok;
  if (input.since !== undefined) listInput.since = input.since;
  const page = await store.list(listInput);
  const result: AuditExportPage = { records: page.items.map(toAuditExportRecord) };
  if (page.nextCursor !== undefined) result.nextCursor = page.nextCursor;
  return result;
}

/**
 * Stream every audit record for Hub ingestion, fetching one page at a time.
 * Yields records in store order and stops when the store reports no
 * nextCursor. Fails fast if a cursor repeats so a faulty store cannot trap
 * the Hub in an endless incremental sync.
 */
export async function* streamAuditExport(
  store: IRunLogStore,
  input: AuditExportInput = {},
): AsyncGenerator<AuditExportRecord, void, void> {
  let cursor = input.cursor;
  for (;;) {
    const page = await listAuditExport(store, { ...input, cursor });
    yield* page.records;
    if (page.nextCursor === undefined) return;
    if (page.nextCursor === cursor) {
      throw new Error("Audit export pagination stalled: cursor did not advance.");
    }
    cursor = page.nextCursor;
  }
}
