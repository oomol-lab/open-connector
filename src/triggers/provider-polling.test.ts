import { describe, expect, it } from "vitest";
import { chargebeeEvent } from "../providers/chargebee/trigger-on-event.ts";

describe("Provider poll triggers", () => {
  it("chargebee.on_event polls events and advances checkpoint", async () => {
    const res = await chargebeeEvent.poll({
      config: { eventTypes: ["subscription_created"] },
      checkpoint: { baseline: 1000, baselineIds: "", scannedAt: 1000, seen: {}, scan: null },
      now: new Date("2026-11-21T00:00:00Z"),
      connector: {
        async execute() {
          return {
            status: 200,
            data: {
              list: [
                { event: { id: "ev_1", event_type: "subscription_created", occurred_at: 1050 } },
                { event: { id: "ev_2", event_type: "invoice_updated", occurred_at: 1060 } },
              ],
            },
          };
        },
      },
    });
    expect(res.events).toHaveLength(1);
    expect(res.events[0]).toMatchObject({ dedupeKey: "ev_1" });
    expect(res.checkpoint).toMatchObject({
      scannedAt: Math.floor(new Date("2026-11-21T00:00:00Z").getTime() / 1000),
      scan: null,
    });
  });
});
