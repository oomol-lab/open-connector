import type { RunLog } from "../storage/runtime-store.ts";

import { describe, expect, it } from "vitest";
import { toAuditExportRecord } from "./audit-export.ts";

function makeRun(overrides: Partial<RunLog> = {}): RunLog {
  return {
    id: "exec-1",
    service: "github",
    actionId: "github.list_repos",
    caller: "http",
    startedAt: "2026-11-01T00:00:00.000Z",
    completedAt: "2026-11-01T00:00:01.000Z",
    durationMs: 1000,
    ok: true,
    runId: "run-123",
    traceId: "trace-456",
    ...overrides,
  };
}

describe("audit export record shape", () => {
  it("contains run_id, trace_id, action, and status for every record", () => {
    const record = toAuditExportRecord(makeRun());
    expect(record.run_id).toBe("run-123");
    expect(record.trace_id).toBe("trace-456");
    expect(record.action).toBe("github.list_repos");
    expect(record.status).toBe("success");
  });

  it("falls back to the execution id when run or trace ids are missing", () => {
    const record = toAuditExportRecord(makeRun({ runId: undefined, traceId: undefined }));
    expect(record.run_id).toBe("exec-1");
    expect(record.trace_id).toBe("exec-1");
  });

  it("reports error status for failed runs", () => {
    const record = toAuditExportRecord(
      makeRun({ ok: false, errorCode: "provider_error", errorMessage: "The provider request failed." }),
    );
    expect(record.status).toBe("error");
    expect(record.errorCode).toBe("provider_error");
  });

  it("carries caller context without access or refresh tokens", () => {
    const record = toAuditExportRecord(
      makeRun({
        connectionId: "conn-1",
        connectionProfile: {
          accountId: "github:octocat",
          displayName: "octocat",
          grantedScopes: ["read"],
        },
        inputSummary: { access_token: "leaked?", refresh_token: "leaked?" },
      }) as RunLog,
    );
    expect(record.connectionId).toBe("conn-1");
    const serialized = JSON.stringify(record);
    expect(serialized).not.toMatch(/access[_-]?token/i);
    expect(serialized).not.toMatch(/refresh[_-]?token/i);
    expect(serialized).not.toContain("leaked?");
  });
});

describe("audit export pagination", () => {
  it("pages incrementally through every record without gaps or repeats", async () => {
    const { listAuditExport } = await import("./audit-export.ts");
    const store = new PagedRunStore(5);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await listAuditExport(store, { limit: 2, cursor });
      expect(page.records.length).toBeGreaterThan(0);
      for (const record of page.records) {
        expect(record.run_id).toBeTruthy();
        expect(record.trace_id).toBeTruthy();
        expect(record.action).toBeTruthy();
        expect(record.status).toMatch(/^(success|error)$/);
      }
      seen.push(...page.records.map((record) => record.run_id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== undefined);
    expect(seen).toEqual(["run-0", "run-1", "run-2", "run-3", "run-4"]);
    expect(pages).toBe(3);
  });
});

class PagedRunStore {
  private readonly runs: RunLog[];
  constructor(count: number) {
    this.runs = Array.from({ length: count }, (_, index) => ({
      id: `exec-${index}`,
      service: "github",
      actionId: "github.list_repos",
      caller: "http" as const,
      startedAt: `2026-11-01T00:00:0${index}.000Z`,
      completedAt: `2026-11-01T00:00:0${index}.500Z`,
      durationMs: 500,
      ok: index % 2 === 0,
      runId: `run-${index}`,
      traceId: `trace-${index}`,
    }));
  }
  async list(input: { limit?: number; cursor?: string } = {}): Promise<{ items: RunLog[]; nextCursor?: string }> {
    const limit = input.limit ?? 50;
    let start = 0;
    if (input.cursor !== undefined) {
      start = Number(JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8")).offset);
    }
    const items = this.runs.slice(start, start + limit);
    const next = start + limit;
    return next < this.runs.length
      ? { items, nextCursor: Buffer.from(JSON.stringify({ offset: next })).toString("base64url") }
      : { items };
  }
  async add(run: RunLog): Promise<{ retentionApplied: boolean }> {
    this.runs.push(run);
    return { retentionApplied: true };
  }
  async get(id: string): Promise<RunLog | undefined> {
    return this.runs.find((run) => run.id === id);
  }
}

describe("audit export streaming", () => {
  it("streams every record across pages in order", async () => {
    const { streamAuditExport } = await import("./audit-export.ts");
    const store = new PagedRunStore(5);
    const records = [];
    for await (const record of streamAuditExport(store, { limit: 2 })) {
      records.push(record);
    }
    expect(records.map((record) => record.run_id)).toEqual(["run-0", "run-1", "run-2", "run-3", "run-4"]);
    expect(records.every((record) => record.trace_id && record.action && record.status)).toBe(true);
  });

  it("rejects out-of-range page sizes", async () => {
    const { listAuditExport } = await import("./audit-export.ts");
    const store = new PagedRunStore(1);
    await expect(listAuditExport(store, { limit: 0 })).rejects.toThrow("limit must be an integer between 1 and 500.");
  });
});
