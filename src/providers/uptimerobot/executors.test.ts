import { describe, expect, it } from "vitest";
import { uptimerobotActionHandlers } from "./executors.ts";

describe("UptimeRobot pagination", () => {
  it("reads the nested pagination block returned by getMonitors", async () => {
    const result = (await uptimerobotActionHandlers.list_monitors!(
      {},
      {
        apiKey: "uptimerobot-key",
        fetcher: async () =>
          Response.json({
            stat: "ok",
            pagination: { offset: 0, limit: 50, total: 2 },
            monitors: [{ id: 1 }, { id: 2 }],
          }),
      },
    )) as { pagination: Record<string, unknown> | null };

    expect(result.pagination).toEqual({ offset: 0, limit: 50, total: 2 });
  });

  it("still reads the top-level counters returned by getAlertContacts", async () => {
    const result = (await uptimerobotActionHandlers.list_alert_contacts!(
      {},
      {
        apiKey: "uptimerobot-key",
        fetcher: async () =>
          Response.json({
            stat: "ok",
            limit: 50,
            offset: 0,
            total: 2,
            alert_contacts: [{ id: "1" }, { id: "2" }],
          }),
      },
    )) as { pagination: Record<string, unknown> | null };

    expect(result.pagination).toEqual({ offset: 0, limit: 50, total: 2 });
  });
});
