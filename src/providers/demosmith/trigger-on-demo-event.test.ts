import type { ConnectorProxyRequest } from "../../triggers/common/proxy.ts";
import type { JsonValue } from "../../triggers/common/types.ts";

import { describe, expect, it } from "vitest";
import { demosmithDemoEvent } from "./trigger-on-demo-event.ts";

type DemoLists = Record<string, Array<Record<string, JsonValue>>>;

const lastPoll = "2026-12-05T11:00:00.000Z";
const thisPoll = "2026-12-05T12:00:00.000Z";

function demo(id: string, status: string, changedAt: string, inputRequestId?: string): Record<string, JsonValue> {
  return {
    id,
    object: "demo",
    status,
    created_at: "2026-12-05T08:00:00Z",
    updated_at: changedAt,
    finished_at: status === "input_required" ? null : changedAt,
    input_request: inputRequestId ? { id: inputRequestId, kind: "question" } : null,
  };
}

function poll(lists: DemoLists, checkpoint: JsonValue, eventTypes?: string[], seen: ConnectorProxyRequest[] = []) {
  return demosmithDemoEvent.poll({
    config: eventTypes ? { eventTypes } : {},
    checkpoint,
    now: new Date(thisPoll),
    connector: {
      async execute(request) {
        seen.push(request);
        const status = String(request.query?.status);
        return { status: 200, data: { count: lists[status]?.length ?? 0, results: lists[status] ?? [] } };
      },
    },
  });
}

describe("demosmith.on_demo_event", () => {
  it("records the current demos as a baseline without reporting them", async () => {
    const seen: ConnectorProxyRequest[] = [];
    const result = await poll({ completed: [demo("d1", "completed", "2026-12-05T10:00:00Z")] }, null, undefined, seen);

    expect(result.events).toEqual([]);
    expect(seen.map((request) => request.query)).toEqual([
      { status: "completed", page_size: 100 },
      { status: "failed", page_size: 100 },
    ]);
    expect(result.checkpoint).toEqual({
      "demo.completed": { keys: ["d1"], since: thisPoll },
      "demo.failed": { keys: [], since: thisPoll },
    });
  });

  it("reports demos that reached a status since the last poll, oldest first", async () => {
    const result = await poll(
      {
        completed: [
          demo("d3", "completed", "2026-12-05T11:40:00Z"),
          demo("d2", "completed", "2026-12-05T11:20:00Z"),
          demo("d1", "completed", "2026-12-05T10:00:00Z"),
        ],
      },
      { "demo.completed": { keys: ["d1"], since: lastPoll } },
      ["demo.completed"],
    );

    expect(result.events.map((event) => event.dedupeKey)).toEqual(["demo.completed:d2", "demo.completed:d3"]);
    expect(result.events[0]?.payload).toMatchObject({ event: "demo.completed", demoId: "d2", inputRequestId: null });
    expect(result.checkpoint).toEqual({ "demo.completed": { keys: ["d3", "d2", "d1"], since: thisPoll } });
  });

  it("reports each input request of a demo once", async () => {
    const result = await poll(
      { input_required: [demo("d1", "input_required", "2026-12-05T11:30:00Z", "r2")] },
      { "demo.input_required": { keys: ["d1:r1"], since: lastPoll } },
      ["demo.input_required"],
    );

    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      dedupeKey: "demo.input_required:d1:r2",
      payload: { demoId: "d1", inputRequestId: "r2" },
    });
  });

  it("ignores demos that finished before the last poll and were pushed back onto the page", async () => {
    const result = await poll(
      { failed: [demo("d9", "failed", "2026-12-05T09:00:00Z")] },
      { "demo.failed": { keys: [], since: lastPoll } },
      ["demo.failed"],
    );

    expect(result.events).toEqual([]);
  });

  it("reports an older demo that finished after the last poll, whenever it was created", async () => {
    const older = { ...demo("d0", "completed", "2026-12-05T11:45:00Z"), created_at: "2026-11-01T08:00:00Z" };
    const result = await poll(
      { completed: [demo("d5", "completed", "2026-12-05T10:30:00Z"), older] },
      { "demo.completed": { keys: ["d5"], since: lastPoll } },
      ["demo.completed"],
    );

    expect(result.events.map((event) => event.dedupeKey)).toEqual(["demo.completed:d0"]);
  });

  it("starts a baseline for an event type added after the first poll", async () => {
    const result = await poll(
      {
        completed: [demo("d1", "completed", "2026-12-05T10:00:00Z")],
        canceled: [demo("d2", "canceled", "2026-12-05T10:00:00Z")],
      },
      { "demo.completed": { keys: ["d1"], since: lastPoll } },
      ["demo.completed", "demo.canceled"],
    );

    expect(result.events).toEqual([]);
    expect(result.checkpoint).toMatchObject({ "demo.canceled": { keys: ["d2"], since: thisPoll } });
  });

  it("defers events past the page limit to the next poll", async () => {
    const completed = Array.from({ length: 100 }, (_, index) =>
      demo(`c${index}`, "completed", new Date(Date.UTC(2026, 11, 5, 11, 0, 100 - index)).toISOString()),
    );
    const failed = [demo("f1", "failed", "2026-12-05T11:30:00Z")];
    const result = await poll(
      { completed, failed },
      { "demo.completed": { keys: [], since: lastPoll }, "demo.failed": { keys: [], since: lastPoll } },
    );

    expect(result.events).toHaveLength(100);
    expect(result.hasMore).toBe(true);
    // The deferred demo keeps the earlier poll time so it is still reported on the next read.
    expect(result.checkpoint).toMatchObject({ "demo.failed": { keys: [], since: lastPoll } });
  });

  it("reports a rejected API key as a connection problem", async () => {
    await expect(
      demosmithDemoEvent.poll({
        config: {},
        checkpoint: null,
        now: new Date(),
        connector: {
          async execute() {
            return { status: 401, data: { error: { code: "unauthorized", message: "Invalid key." } } };
          },
        },
      }),
    ).rejects.toMatchObject({ name: "PollConnectionError" });
  });
});
