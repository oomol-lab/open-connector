import type { ProviderFetch } from "../provider-runtime.ts";

import { describe, expect, it } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { googlecalendarActions } from "./actions.ts";
import { googlecalendarEventActionHandlers } from "./runtime-events.ts";

const accessToken = "google-calendar-access-token";
const createdEvent = {
  id: "evt-1",
  etag: '"etag-1"',
  status: "confirmed",
  summary: "Standup",
};
const eventPayload = {
  summary: "Standup",
  start: { dateTime: "2026-08-19T09:00:00Z" },
  end: { dateTime: "2026-08-19T09:30:00Z" },
  attendees: [{ email: "alice@example.com" }],
};
const existingEvent = {
  id: "evt-1",
  etag: '"etag-1"',
  status: "confirmed",
  summary: "Standup",
  attendees: [
    { email: "alice@example.com", displayName: "Alice", responseStatus: "accepted" },
    { email: "bob@example.com", responseStatus: "tentative" },
  ],
};

interface CapturedRequest {
  method: string;
  url: URL;
  body: unknown;
  headers: Headers;
}

describe("googlecalendar event write sendUpdates", () => {
  it.each(["create_event", "update_event", "patch_event", "delete_event", "move_event", "quick_add_event"] as const)(
    "exposes optional sendUpdates on %s without changing required fields",
    (name) => {
      const action = googlecalendarActions.find((candidate) => candidate.name === name);

      expect(action?.inputSchema.properties).toEqual(
        expect.objectContaining({
          sendUpdates: expect.objectContaining({
            type: "string",
            enum: ["all", "externalOnly", "none"],
          }),
        }),
      );
      expect(action?.inputSchema.required).not.toContain("sendUpdates");
    },
  );

  // events.import is the only event write Google does not accept sendUpdates on.
  it.each(["get_event", "list_events", "import_event"] as const)("does not add sendUpdates to %s", (name) => {
    const action = googlecalendarActions.find((candidate) => candidate.name === name);

    expect(action?.inputSchema.properties).not.toHaveProperty("sendUpdates");
  });

  it("forwards sendUpdates on create_event as a query param, not an event body field", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(createdEvent)]);

    const output = await createEvent(
      {
        calendarId: "cal-1",
        sendUpdates: "all",
        event: {
          ...eventPayload,
          conferenceData: { createRequest: { requestId: "meet-1" } },
        },
      },
      fetcher,
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url.pathname).toBe("/calendar/v3/calendars/cal-1/events");
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBe("all");
    expect(requests[0]?.url.searchParams.get("conferenceDataVersion")).toBe("1");
    expect(requests[0]?.body).toEqual({
      ...eventPayload,
      conferenceData: { createRequest: { requestId: "meet-1" } },
    });
    expect(output).toEqual(createdEvent);
  });

  it("omits sendUpdates from create_event when the caller does not set a notification policy", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(createdEvent)]);

    await createEvent(
      {
        calendarId: "cal-1",
        event: eventPayload,
      },
      fetcher,
    );

    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBeNull();
  });

  it("keeps sendUpdates off the update_event GET and puts it on the PUT", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(createdEvent),
      Response.json({ ...createdEvent, summary: "Retro" }),
    ]);

    await updateEvent(
      {
        calendarId: "cal-1",
        eventId: "evt-1",
        sendUpdates: "externalOnly",
        event: { summary: "Retro" },
      },
      fetcher,
    );

    expect(requests).toHaveLength(2);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBeNull();
    expect(requests[1]?.method).toBe("PUT");
    expect(requests[1]?.url.pathname).toBe("/calendar/v3/calendars/cal-1/events/evt-1");
    expect(requests[1]?.url.searchParams.get("sendUpdates")).toBe("externalOnly");
    expect(requests[1]?.headers.get("if-match")).toBe('"etag-1"');
    expect(requests[1]?.body).toEqual({ status: "confirmed", summary: "Retro" });
  });

  it("refuses update_event when the GET payload has no ETag", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json({
        id: "evt-1",
        status: "confirmed",
        summary: "Standup",
      }),
    ]);

    await expect(
      updateEvent(
        {
          calendarId: "cal-1",
          eventId: "evt-1",
          event: { summary: "Retro" },
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(502, "googlecalendar returned an event without an etag"));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
  });

  it("refuses update_event when the event re-read after a 412 has no ETag", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(createdEvent),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
      Response.json({ id: "evt-1", status: "confirmed", summary: "Standup" }),
    ]);

    await expect(
      updateEvent(
        {
          calendarId: "cal-1",
          eventId: "evt-1",
          event: { summary: "Retro" },
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(502, "googlecalendar returned an event without an etag"));
    expect(requests.map((request) => request.method)).toEqual(["GET", "PUT", "GET"]);
  });

  it("does not retry update_event when the PUT fails for a reason other than If-Match", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(createdEvent),
      new Response(JSON.stringify({ error: { message: "Insufficient permission" } }), { status: 403 }),
    ]);

    await expect(
      updateEvent(
        {
          calendarId: "cal-1",
          eventId: "evt-1",
          event: { summary: "Retro" },
        },
        fetcher,
      ),
    ).rejects.toMatchObject({ status: 403, message: "Insufficient permission" });
    expect(requests.map((request) => request.method)).toEqual(["GET", "PUT"]);
  });

  it("retries the update_event PUT at most once and surfaces a second If-Match 412", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(createdEvent),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
      Response.json({ ...createdEvent, etag: '"etag-2"' }),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
    ]);

    await expect(
      updateEvent(
        {
          calendarId: "cal-1",
          eventId: "evt-1",
          event: { summary: "Retro" },
        },
        fetcher,
      ),
    ).rejects.toMatchObject({ status: 412, message: "Precondition Failed" });
    expect(requests.map((request) => request.method)).toEqual(["GET", "PUT", "GET", "PUT"]);
  });

  it("re-GETs and retries update_event PUT after an If-Match 412", async () => {
    const concurrentEvent = {
      ...createdEvent,
      etag: '"etag-2"',
      attendees: [{ email: "cara@example.com" }],
    };
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(createdEvent),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
      Response.json(concurrentEvent),
      Response.json({ ...concurrentEvent, summary: "Retro" }),
    ]);

    await updateEvent(
      {
        calendarId: "cal-1",
        eventId: "evt-1",
        sendUpdates: "all",
        event: { summary: "Retro" },
      },
      fetcher,
    );

    expect(requests.map((request) => request.method)).toEqual(["GET", "PUT", "GET", "PUT"]);
    expect(requests[1]?.headers.get("if-match")).toBe('"etag-1"');
    expect(requests[1]?.url.searchParams.get("sendUpdates")).toBe("all");
    expect(requests[3]?.headers.get("if-match")).toBe('"etag-2"');
    expect(requests[3]?.url.searchParams.get("sendUpdates")).toBe("all");
    expect(requests[3]?.body).toEqual({
      status: "confirmed",
      summary: "Retro",
      attendees: [{ email: "cara@example.com" }],
    });
  });

  it("forwards sendUpdates on patch_event", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(createdEvent)]);

    await patchEvent(
      {
        calendarId: "cal-1",
        eventId: "evt-1",
        sendUpdates: "none",
        event: { location: "Room 2" },
      },
      fetcher,
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("PATCH");
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBe("none");
    expect(requests[0]?.body).toEqual({ location: "Room 2" });
  });

  it("forwards sendUpdates on delete_event", async () => {
    const { fetcher, requests } = stubCalendarResponses([new Response(null, { status: 204 })]);

    const output = await deleteEvent(
      {
        calendarId: "cal-1",
        eventId: "evt-1",
        sendUpdates: "all",
      },
      fetcher,
    );

    expect(output).toEqual({ success: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("DELETE");
    expect(requests[0]?.url.pathname).toBe("/calendar/v3/calendars/cal-1/events/evt-1");
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBe("all");
    expect(requests[0]?.body).toBeUndefined();
  });

  it("still forwards sendUpdates on a delete_event that Google reports as already gone", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      new Response(JSON.stringify({ error: { message: "Not Found" } }), { status: 404 }),
    ]);

    const output = await deleteEvent(
      {
        calendarId: "cal-1",
        eventId: "evt-1",
        sendUpdates: "none",
      },
      fetcher,
    );

    expect(output).toEqual({ success: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBe("none");
  });

  it("forwards sendUpdates on move_event alongside the destination calendar", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(createdEvent)]);

    await moveEvent(
      {
        calendarId: "cal-1",
        eventId: "evt-1",
        destinationCalendarId: "cal-2",
        sendUpdates: "all",
      },
      fetcher,
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url.pathname).toBe("/calendar/v3/calendars/cal-1/events/evt-1/move");
    expect(requests[0]?.url.searchParams.get("destination")).toBe("cal-2");
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBe("all");
  });

  it("omits sendUpdates from move_event when the caller does not set a notification policy", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(createdEvent)]);

    await moveEvent({ calendarId: "cal-1", eventId: "evt-1", destinationCalendarId: "cal-2" }, fetcher);

    expect(requests[0]?.url.searchParams.get("destination")).toBe("cal-2");
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBeNull();
  });

  it("forwards sendUpdates on quick_add_event alongside the natural-language text", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(createdEvent)]);

    await quickAddEvent(
      {
        calendarId: "cal-1",
        text: "Standup tomorrow 9am",
        sendUpdates: "externalOnly",
      },
      fetcher,
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url.pathname).toBe("/calendar/v3/calendars/cal-1/events/quickAdd");
    expect(requests[0]?.url.searchParams.get("text")).toBe("Standup tomorrow 9am");
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBe("externalOnly");
  });

  it("returns 400 when sendUpdates is not a supported notification policy", async () => {
    const { fetcher, requests } = stubCalendarResponses([]);

    await expect(
      createEvent(
        {
          calendarId: "cal-1",
          sendUpdates: "guests",
          event: eventPayload,
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(400, "sendUpdates must be all, externalOnly, or none"));
    expect(requests).toHaveLength(0);
  });

  it("rejects invalid update_event sendUpdates before reading the event", async () => {
    const { fetcher, requests } = stubCalendarResponses([]);

    await expect(
      updateEvent(
        {
          calendarId: "cal-1",
          eventId: "evt-1",
          sendUpdates: "guests",
          event: { summary: "Retro" },
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(400, "sendUpdates must be all, externalOnly, or none"));
    expect(requests).toHaveLength(0);
  });

  it("rejects a supplied empty sendUpdates instead of treating it as omitted", async () => {
    const { fetcher, requests } = stubCalendarResponses([]);

    await expect(
      createEvent(
        {
          calendarId: "cal-1",
          sendUpdates: "",
          event: eventPayload,
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(400, "sendUpdates must be all, externalOnly, or none"));
    expect(requests).toHaveLength(0);
  });
});

describe("googlecalendar attendee action definitions", () => {
  it.each(["add_attendee", "remove_attendee"] as const)(
    "registers %s with eventId and attendeeEmail required and calendarId defaulted to primary",
    (name) => {
      const action = googlecalendarActions.find((candidate) => candidate.name === name);

      expect(action).toBeDefined();
      expect(action?.inputSchema.required).toEqual(["eventId", "attendeeEmail"]);
      expect(action?.inputSchema.properties).toMatchObject({
        calendarId: { default: "primary" },
        sendUpdates: { type: "string", enum: ["all", "externalOnly", "none"] },
      });
    },
  );

  // Only the new action may pick a notification default; remove_attendee is already
  // published and must keep sending whatever Google defaults to when it is omitted.
  it("defaults sendUpdates to all on add_attendee and leaves remove_attendee undefaulted", () => {
    const add = googlecalendarActions.find((candidate) => candidate.name === "add_attendee");
    const remove = googlecalendarActions.find((candidate) => candidate.name === "remove_attendee");

    expect(add?.inputSchema.properties).toMatchObject({ sendUpdates: { default: "all" } });
    expect(remove?.inputSchema.properties).toEqual(
      expect.objectContaining({
        sendUpdates: {
          type: "string",
          enum: ["all", "externalOnly", "none"],
          description: expect.any(String),
        },
      }),
    );
  });
});

describe("googlecalendar.add_attendee", () => {
  it("GETs the event then PATCHes a merged attendees array that keeps existing guests", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(existingEvent),
      Response.json({
        ...existingEvent,
        attendees: [
          ...existingEvent.attendees,
          { email: "cara@example.com", displayName: "Cara", optional: true, responseStatus: "needsAction" },
        ],
      }),
    ]);

    const output = await addAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "cara@example.com",
        displayName: "Cara",
        optional: true,
      },
      fetcher,
    );

    expect(requests).toHaveLength(2);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url.pathname).toBe("/calendar/v3/calendars/cal-1/events/evt-1");
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBeNull();
    expect(requests[1]?.method).toBe("PATCH");
    expect(requests[1]?.url.pathname).toBe("/calendar/v3/calendars/cal-1/events/evt-1");
    expect(requests[1]?.url.searchParams.get("sendUpdates")).toBe("all");
    expect(requests[1]?.headers.get("if-match")).toBe('"etag-1"');
    expect(requests[1]?.body).toEqual({
      attendees: [
        { email: "alice@example.com", displayName: "Alice", responseStatus: "accepted" },
        { email: "bob@example.com", responseStatus: "tentative" },
        { email: "cara@example.com", displayName: "Cara", optional: true },
      ],
    });
    expect(output).toMatchObject({
      id: "evt-1",
      attendees: expect.arrayContaining([
        expect.objectContaining({ email: "cara@example.com", displayName: "Cara", optional: true }),
      ]),
    });
  });

  it("returns the GET payload and skips PATCH when the email is already on the event", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(existingEvent)]);

    const output = await addAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "Alice@Example.com",
      },
      fetcher,
    );

    expect(output).toEqual(existingEvent);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
  });

  it("sends sendUpdates=none on the PATCH URL when requested", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(existingEvent), Response.json(existingEvent)]);

    await addAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "cara@example.com",
        sendUpdates: "none",
      },
      fetcher,
    );

    expect(requests).toHaveLength(2);
    expect(requests[1]?.method).toBe("PATCH");
    expect(requests[1]?.url.searchParams.get("sendUpdates")).toBe("none");
  });

  it("uses the primary calendar when calendarId is omitted", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(existingEvent), Response.json(existingEvent)]);

    await addAttendee(
      {
        eventId: "evt-1",
        attendeeEmail: "cara@example.com",
      },
      fetcher,
    );

    expect(requests).toHaveLength(2);
    expect(requests[0]?.url.pathname).toBe("/calendar/v3/calendars/primary/events/evt-1");
    expect(requests[1]?.url.pathname).toBe("/calendar/v3/calendars/primary/events/evt-1");
  });

  it("returns 400 when attendeeEmail is missing", async () => {
    const { fetcher, requests } = stubCalendarResponses([]);

    await expect(addAttendee({ eventId: "evt-1" }, fetcher)).rejects.toEqual(
      new ProviderRequestError(400, "attendeeEmail is required"),
    );
    expect(requests).toHaveLength(0);
  });

  it("returns 400 before fetching when sendUpdates is invalid", async () => {
    const { fetcher, requests } = stubCalendarResponses([]);

    await expect(
      addAttendee(
        {
          eventId: "evt-1",
          attendeeEmail: "cara@example.com",
          sendUpdates: "everyone",
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(400, "sendUpdates must be all, externalOnly, or none"));
    expect(requests).toHaveLength(0);
  });

  it("returns 400 before fetching when sendUpdates is empty instead of treating it as omitted", async () => {
    const { fetcher, requests } = stubCalendarResponses([]);

    await expect(
      addAttendee(
        {
          eventId: "evt-1",
          attendeeEmail: "cara@example.com",
          sendUpdates: "",
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(400, "sendUpdates must be all, externalOnly, or none"));
    expect(requests).toHaveLength(0);
  });

  it("adds the first attendee when the event has no attendees array", async () => {
    const eventWithoutGuests = { id: "evt-1", etag: '"etag-empty"', status: "confirmed", summary: "Standup" };
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(eventWithoutGuests),
      Response.json({
        ...eventWithoutGuests,
        attendees: [{ email: "cara@example.com" }],
      }),
    ]);

    await addAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "cara@example.com",
      },
      fetcher,
    );

    expect(requests[1]?.body).toEqual({
      attendees: [{ email: "cara@example.com" }],
    });
    expect(requests[1]?.headers.get("if-match")).toBe('"etag-empty"');
  });

  it("refuses to PATCH when the GET payload has no ETag", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json({
        id: "evt-1",
        status: "confirmed",
        summary: "Standup",
      }),
    ]);

    await expect(
      addAttendee(
        {
          eventId: "evt-1",
          calendarId: "cal-1",
          attendeeEmail: "cara@example.com",
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(502, "googlecalendar returned an event without an etag"));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
  });

  it("refuses to PATCH when Google omitted attendees from the GET payload", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json({
        ...existingEvent,
        attendeesOmitted: true,
      }),
    ]);

    await expect(
      addAttendee(
        {
          eventId: "evt-1",
          calendarId: "cal-1",
          attendeeEmail: "cara@example.com",
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(502, "googlecalendar returned an event with some attendees omitted"));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
  });

  it("re-fetches, merges, and retries PATCH after an If-Match 412", async () => {
    const concurrentEvent = {
      ...existingEvent,
      etag: '"etag-2"',
      attendees: [...existingEvent.attendees, { email: "dan@example.com", responseStatus: "needsAction" }],
    };
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(existingEvent),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
      Response.json(concurrentEvent),
      Response.json({
        ...concurrentEvent,
        attendees: [...concurrentEvent.attendees, { email: "cara@example.com" }],
      }),
    ]);

    await addAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "cara@example.com",
      },
      fetcher,
    );

    expect(requests.map((request) => request.method)).toEqual(["GET", "PATCH", "GET", "PATCH"]);
    expect(requests[1]?.headers.get("if-match")).toBe('"etag-1"');
    expect(requests[3]?.headers.get("if-match")).toBe('"etag-2"');
    expect(requests[3]?.body).toEqual({
      attendees: [
        { email: "alice@example.com", displayName: "Alice", responseStatus: "accepted" },
        { email: "bob@example.com", responseStatus: "tentative" },
        { email: "dan@example.com", responseStatus: "needsAction" },
        { email: "cara@example.com" },
      ],
    });
  });

  it("returns the re-fetched event without a second PATCH when the retry finds the guest already added", async () => {
    const concurrentEvent = {
      ...existingEvent,
      etag: '"etag-2"',
      attendees: [...existingEvent.attendees, { email: "Cara@Example.com", responseStatus: "needsAction" }],
    };
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(existingEvent),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
      Response.json(concurrentEvent),
    ]);

    const output = await addAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "cara@example.com",
      },
      fetcher,
    );

    expect(requests.map((request) => request.method)).toEqual(["GET", "PATCH", "GET"]);
    expect(output).toEqual(concurrentEvent);
  });

  it("retries the PATCH at most once and surfaces a second If-Match 412", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(existingEvent),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
      Response.json({ ...existingEvent, etag: '"etag-2"' }),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
    ]);

    await expect(
      addAttendee(
        {
          eventId: "evt-1",
          calendarId: "cal-1",
          attendeeEmail: "cara@example.com",
        },
        fetcher,
      ),
    ).rejects.toMatchObject({ status: 412, message: "Precondition Failed" });
    expect(requests.map((request) => request.method)).toEqual(["GET", "PATCH", "GET", "PATCH"]);
  });

  it("surfaces a non-412 PATCH error without retrying", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(existingEvent),
      new Response(JSON.stringify({ error: { message: "Insufficient permission" } }), { status: 403 }),
    ]);

    await expect(
      addAttendee(
        {
          eventId: "evt-1",
          calendarId: "cal-1",
          attendeeEmail: "cara@example.com",
        },
        fetcher,
      ),
    ).rejects.toMatchObject({ status: 403, message: "Insufficient permission" });
    expect(requests.map((request) => request.method)).toEqual(["GET", "PATCH"]);
  });

  it("preserves existing attendees' responseStatus and displayName in the PATCH body", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(existingEvent), Response.json(existingEvent)]);

    await addAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "cara@example.com",
      },
      fetcher,
    );

    expect(requests[1]?.body).toEqual({
      attendees: [
        { email: "alice@example.com", displayName: "Alice", responseStatus: "accepted" },
        { email: "bob@example.com", responseStatus: "tentative" },
        { email: "cara@example.com" },
      ],
    });
  });
});

describe("googlecalendar.remove_attendee", () => {
  it("GETs the event then PATCHes remaining attendees with If-Match and no sendUpdates by default", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(existingEvent),
      Response.json({
        ...existingEvent,
        attendees: [{ email: "alice@example.com", displayName: "Alice", responseStatus: "accepted" }],
      }),
    ]);

    const output = await removeAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "Bob@Example.com",
      },
      fetcher,
    );

    expect(requests).toHaveLength(2);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url.searchParams.get("sendUpdates")).toBeNull();
    expect(requests[1]?.method).toBe("PATCH");
    expect(requests[1]?.url.pathname).toBe("/calendar/v3/calendars/cal-1/events/evt-1");
    expect(requests[1]?.url.searchParams.get("sendUpdates")).toBeNull();
    expect(requests[1]?.headers.get("if-match")).toBe('"etag-1"');
    expect(requests[1]?.body).toEqual({
      attendees: [{ email: "alice@example.com", displayName: "Alice", responseStatus: "accepted" }],
    });
    expect(output).toMatchObject({
      id: "evt-1",
      attendees: [{ email: "alice@example.com", displayName: "Alice", responseStatus: "accepted" }],
    });
  });

  it("sends sendUpdates=none on the PATCH URL when requested", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(existingEvent), Response.json(existingEvent)]);

    await removeAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "bob@example.com",
        sendUpdates: "none",
      },
      fetcher,
    );

    expect(requests[1]?.url.searchParams.get("sendUpdates")).toBe("none");
  });

  it("sends sendUpdates=all on the PATCH URL when the caller asks for cancellations", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(existingEvent), Response.json(existingEvent)]);

    await removeAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "bob@example.com",
        sendUpdates: "all",
      },
      fetcher,
    );

    expect(requests[1]?.url.searchParams.get("sendUpdates")).toBe("all");
  });

  it("uses the primary calendar when calendarId is omitted", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(existingEvent), Response.json(existingEvent)]);

    await removeAttendee(
      {
        eventId: "evt-1",
        attendeeEmail: "bob@example.com",
      },
      fetcher,
    );

    expect(requests[0]?.url.pathname).toBe("/calendar/v3/calendars/primary/events/evt-1");
    expect(requests[1]?.url.pathname).toBe("/calendar/v3/calendars/primary/events/evt-1");
  });

  it("returns 400 when the attendee is not on the event", async () => {
    const { fetcher, requests } = stubCalendarResponses([Response.json(existingEvent)]);

    await expect(
      removeAttendee(
        {
          eventId: "evt-1",
          calendarId: "cal-1",
          attendeeEmail: "cara@example.com",
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(400, "attendee not found: cara@example.com"));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
  });

  it("returns 400 before fetching when sendUpdates is invalid", async () => {
    const { fetcher, requests } = stubCalendarResponses([]);

    await expect(
      removeAttendee(
        {
          eventId: "evt-1",
          attendeeEmail: "bob@example.com",
          sendUpdates: "everyone",
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(400, "sendUpdates must be all, externalOnly, or none"));
    expect(requests).toHaveLength(0);
  });

  it("returns 400 before fetching when sendUpdates is empty instead of treating it as omitted", async () => {
    const { fetcher, requests } = stubCalendarResponses([]);

    await expect(
      removeAttendee(
        {
          eventId: "evt-1",
          attendeeEmail: "bob@example.com",
          sendUpdates: "",
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(400, "sendUpdates must be all, externalOnly, or none"));
    expect(requests).toHaveLength(0);
  });

  it("retries the PATCH at most once and surfaces a second If-Match 412", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(existingEvent),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
      Response.json({ ...existingEvent, etag: '"etag-2"' }),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
    ]);

    await expect(
      removeAttendee(
        {
          eventId: "evt-1",
          calendarId: "cal-1",
          attendeeEmail: "bob@example.com",
        },
        fetcher,
      ),
    ).rejects.toMatchObject({ status: 412, message: "Precondition Failed" });
    expect(requests.map((request) => request.method)).toEqual(["GET", "PATCH", "GET", "PATCH"]);
  });

  it("refuses to PATCH when Google omitted attendees from the GET payload", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json({
        ...existingEvent,
        attendeesOmitted: true,
      }),
    ]);

    await expect(
      removeAttendee(
        {
          eventId: "evt-1",
          calendarId: "cal-1",
          attendeeEmail: "bob@example.com",
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(502, "googlecalendar returned an event with some attendees omitted"));
    expect(requests).toHaveLength(1);
  });

  it("refuses to PATCH when the GET payload has no ETag", async () => {
    const { fetcher, requests } = stubCalendarResponses([
      Response.json({
        id: "evt-1",
        status: "confirmed",
        attendees: existingEvent.attendees,
      }),
    ]);

    await expect(
      removeAttendee(
        {
          eventId: "evt-1",
          calendarId: "cal-1",
          attendeeEmail: "bob@example.com",
        },
        fetcher,
      ),
    ).rejects.toEqual(new ProviderRequestError(502, "googlecalendar returned an event without an etag"));
    expect(requests).toHaveLength(1);
  });

  it("re-fetches, removes, and retries PATCH after an If-Match 412", async () => {
    const concurrentEvent = {
      ...existingEvent,
      etag: '"etag-2"',
      attendees: [...existingEvent.attendees, { email: "dan@example.com", responseStatus: "needsAction" }],
    };
    const { fetcher, requests } = stubCalendarResponses([
      Response.json(existingEvent),
      new Response(JSON.stringify({ error: { message: "Precondition Failed" } }), { status: 412 }),
      Response.json(concurrentEvent),
      Response.json({
        ...concurrentEvent,
        attendees: concurrentEvent.attendees.filter((attendee) => attendee.email !== "bob@example.com"),
      }),
    ]);

    await removeAttendee(
      {
        eventId: "evt-1",
        calendarId: "cal-1",
        attendeeEmail: "bob@example.com",
      },
      fetcher,
    );

    expect(requests.map((request) => request.method)).toEqual(["GET", "PATCH", "GET", "PATCH"]);
    expect(requests[1]?.headers.get("if-match")).toBe('"etag-1"');
    expect(requests[3]?.headers.get("if-match")).toBe('"etag-2"');
    expect(requests[3]?.body).toEqual({
      attendees: [
        { email: "alice@example.com", displayName: "Alice", responseStatus: "accepted" },
        { email: "dan@example.com", responseStatus: "needsAction" },
      ],
    });
  });
});

describe("googlecalendar.list_events_all_calendars", () => {
  it("keeps paging past an empty page that still carries a nextPageToken", async () => {
    // Google documents that an events.list page can hold no items while more results remain.
    const { fetcher, requests } = stubCalendarResponses([
      Response.json({ items: [], nextPageToken: "page-2" }),
      Response.json({ items: [{ id: "evt-2", summary: "Planning", start: { dateTime: "2026-08-19T10:00:00Z" } }] }),
    ]);

    const output = (await googlecalendarEventActionHandlers.list_events_all_calendars!(
      {
        calendarIds: ["cal-1"],
        timeMin: "2026-08-19T00:00:00Z",
        timeMax: "2026-08-20T00:00:00Z",
      },
      { accessToken, fetcher },
    )) as { events: Array<Record<string, unknown>> };

    expect(requests).toHaveLength(2);
    expect(requests[1]?.url.searchParams.get("pageToken")).toBe("page-2");
    expect(output.events.map((event) => event.id)).toEqual(["evt-2"]);
  });
});

function addAttendee(input: Record<string, unknown>, fetcher: ProviderFetch) {
  return googlecalendarEventActionHandlers.add_attendee!(input, { accessToken, fetcher });
}

function createEvent(input: Record<string, unknown>, fetcher: ProviderFetch) {
  return googlecalendarEventActionHandlers.create_event!(input, { accessToken, fetcher });
}

function updateEvent(input: Record<string, unknown>, fetcher: ProviderFetch) {
  return googlecalendarEventActionHandlers.update_event!(input, { accessToken, fetcher });
}

function patchEvent(input: Record<string, unknown>, fetcher: ProviderFetch) {
  return googlecalendarEventActionHandlers.patch_event!(input, { accessToken, fetcher });
}

function deleteEvent(input: Record<string, unknown>, fetcher: ProviderFetch) {
  return googlecalendarEventActionHandlers.delete_event!(input, { accessToken, fetcher });
}

function moveEvent(input: Record<string, unknown>, fetcher: ProviderFetch) {
  return googlecalendarEventActionHandlers.move_event!(input, { accessToken, fetcher });
}

function quickAddEvent(input: Record<string, unknown>, fetcher: ProviderFetch) {
  return googlecalendarEventActionHandlers.quick_add_event!(input, { accessToken, fetcher });
}

function removeAttendee(input: Record<string, unknown>, fetcher: ProviderFetch) {
  return googlecalendarEventActionHandlers.remove_attendee!(input, { accessToken, fetcher });
}

function stubCalendarResponses(responses: Response[]): { fetcher: ProviderFetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const pending = [...responses];
  const fetcher: ProviderFetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    // Only GET/HEAD are guaranteed body-less. Reading every other method, DELETE
    // included, is what makes "this request carried no body" a real assertion.
    const rawBody = request.method === "GET" || request.method === "HEAD" ? "" : await request.text().catch(() => "");
    requests.push({
      method: request.method,
      url: new URL(request.url),
      headers: request.headers,
      body: rawBody === "" ? undefined : parseCapturedBody(rawBody),
    });
    const response = pending.shift();
    if (!response) {
      throw new Error(`Unexpected Google Calendar request to ${request.url}`);
    }
    return response;
  };
  return { fetcher, requests };
}

function parseCapturedBody(rawBody: string): unknown {
  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    return rawBody;
  }
}
