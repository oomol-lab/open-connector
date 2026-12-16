import { describe, expect, it } from "vitest";
import { quoActionHandlers } from "./runtime.ts";

describe("Quo conversations and calls", () => {
  it("encodes participants and follows both list cursors", async () => {
    const urls: URL[] = [];
    const context = {
      apiKey: "test-key",
      fetcher: (async (input, init) => {
        urls.push(new URL(String(input)));
        expect(new Headers(init?.headers).get("authorization")).toBe("test-key");
        return Response.json({ data: [], nextPageToken: "next" });
      }) as typeof fetch,
    };
    await quoActionHandlers.list_calls(
      { phoneNumberId: "PN1", userId: "US2", participants: ["+15555555555"], pageToken: "calls" },
      context,
    );
    await quoActionHandlers.list_conversations(
      {
        phoneNumbers: ["PN1", "+15555555555"],
        excludeInactive: false,
        userId: "US1",
        updatedBefore: "2026-10-18T00:00:00Z",
        createdAfter: "2026-10-01T00:00:00Z",
        createdBefore: "2026-10-16T00:00:00Z",
        updatedAfter: "2026-10-17T00:00:00Z",
        pageToken: "conversations",
      },
      context,
    );
    expect(urls.map((url) => url.searchParams.get("maxResults"))).toEqual(["10", "10"]);
    await quoActionHandlers.list_calls(
      { phoneNumberId: "PN1", participants: ["+15555555555"], maxResults: 1 },
      context,
    );
    await quoActionHandlers.list_conversations({ maxResults: 100 }, context);
    expect(urls.slice(2).map((url) => url.searchParams.get("maxResults"))).toEqual(["1", "100"]);
    expect(urls[0].pathname).toBe("/v1/calls");
    expect(urls[1].pathname).toBe("/v1/conversations");
    expect(Object.fromEntries(urls[1].searchParams)).toMatchObject({
      userId: "US1",
      excludeInactive: "false",
      updatedBefore: "2026-10-18T00:00:00Z",
      createdAfter: "2026-10-01T00:00:00Z",
      createdBefore: "2026-10-16T00:00:00Z",
    });
    expect(urls[0].searchParams.get("userId")).toBe("US2");
    expect(urls[1].searchParams.getAll("phoneNumbers")).toEqual(["PN1", "+15555555555"]);
    expect(urls[0].searchParams.getAll("participants")).toEqual(["+15555555555"]);
    expect(urls[0].searchParams.has("participants[]")).toBe(false);
    expect(urls[0].searchParams.get("pageToken")).toBe("calls");
    expect(urls[1].searchParams.get("updatedAfter")).toBe("2026-10-17T00:00:00Z");
    expect(urls[1].searchParams.get("pageToken")).toBe("conversations");
  });

  it("treats a missing voicemail as absent but preserves permission and rate-limit failures", async () => {
    const read = (status: number, code?: string) =>
      quoActionHandlers.get_call_voicemail(
        { callId: "AC1" },
        {
          apiKey: "test-key",
          fetcher: (async () => Response.json({ message: "test", code }, { status })) as typeof fetch,
        },
      );
    await expect(read(404)).rejects.toMatchObject({ status: 400 });
    await expect(read(404, "1200404")).resolves.toEqual({ data: null });
    await expect(read(403)).rejects.toMatchObject({ status: 403 });
    await expect(read(429)).rejects.toMatchObject({ status: 429 });
  });

  it("reads the transcript without fetching its recording URL", async () => {
    let reads = 0;
    const data = {
      id: "VM1",
      transcript: "Call back please",
      recordingUrl: "https://example.com/audio.mp3",
      status: "completed",
    };
    const result = await quoActionHandlers.get_call_voicemail(
      { callId: "AC1" },
      {
        apiKey: "test-key",
        fetcher: (async (input) => {
          reads++;
          expect(new URL(String(input)).pathname).toBe("/v1/call-voicemails/AC1");
          return Response.json({ data });
        }) as typeof fetch,
      },
    );
    expect(result).toEqual({ data });
    expect(reads).toBe(1);
  });

  it("returns recording segments in server order without requesting any audio", async () => {
    const data = [
      { id: "CR1", status: "completed", url: "https://media.example/one.mp3" },
      { id: "CR2", status: "in-progress", url: null },
    ];
    let requests = 0;
    const result = await quoActionHandlers.get_call_recordings(
      { callId: "AC1" },
      {
        apiKey: "test-key",
        fetcher: async (input, init) => {
          requests++;
          expect(new URL(String(input)).pathname).toBe("/v1/call-recordings/AC1");
          expect(new Headers(init?.headers).get("authorization")).toBe("test-key");
          return Response.json({ data });
        },
      },
    );
    expect(result).toEqual({ data });
    expect(requests).toBe(1);
  });

  it("keeps a missing recording lookup distinct from a missing voicemail", async () => {
    await expect(
      quoActionHandlers.get_call_recordings(
        { callId: "AC1" },
        {
          apiKey: "test-key",
          fetcher: async () => Response.json({ message: "Missing call" }, { status: 404 }),
        },
      ),
    ).rejects.toThrow("Missing call");
  });
});
