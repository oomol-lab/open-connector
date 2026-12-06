import { describe, expect, it } from "vitest";
import { calendlyActionHandlers } from "./runtime.ts";

const eventTypeUri = "https://api.calendly.com/event_types/AAAAAAAAAAAAAAAA";

function context(respond: () => Response, seen: Array<{ url: string; init?: RequestInit }> = []) {
  return {
    accessToken: "calendly-access-token",
    fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: url.toString(), init });
      return respond();
    }) as typeof fetch,
  };
}

describe("Calendly event type availability schedule update", () => {
  it("sends the event type as a query parameter on the documented collection path", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const result = await calendlyActionHandlers.update_event_type_availability_schedule(
      {
        eventTypeUri,
        availability_rule: { timezone: "America/New_York", rules: [{ type: "wday", intervals: [] }] },
        availability_setting: "host",
      },
      context(
        () =>
          Response.json({
            resource: { uri: "https://api.calendly.com/event_type_availability_schedules/1" },
          }),
        seen,
      ),
    );

    const url = new URL(String(seen[0]?.url));
    expect(seen[0]?.init?.method).toBe("PATCH");
    expect(url.pathname).toBe("/event_type_availability_schedules");
    expect(url.searchParams.get("event_type")).toBe(eventTypeUri);
    expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({
      availability_rule: { timezone: "America/New_York", rules: [{ type: "wday", intervals: [] }] },
      availability_setting: "host",
    });
    expect(result).toEqual({
      resource: { uri: "https://api.calendly.com/event_type_availability_schedules/1" },
    });
  });
});
