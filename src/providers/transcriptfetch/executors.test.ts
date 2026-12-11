import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "tf_live_test",
  values: {},
  profile: { accountId: "transcriptfetch:user:u_1", displayName: "TranscriptFetch u_1", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = {
  getCredential: async () => credential,
};

/** A TranscriptFetch success answer around one `data` object. */
function answer(data: Record<string, unknown>, spent = 1): Response {
  return Response.json({
    ok: true,
    request_id: "req_1",
    data,
    usage: { credits_spent: spent, balance: 99, bytes: 10 },
  });
}

/** A TranscriptFetch error answer. */
function failure(status: number, code: string, number: number, message: string): Response {
  return Response.json(
    {
      ok: false,
      request_id: "req_2",
      error: { code, number, message, docs: `https://transcriptfetch.com/docs/errors/${code}` },
    },
    { status },
  );
}

/** The answer TranscriptFetch gives, with HTTP 202, when transcribing audio takes longer than it holds a request. */
function accepted(jobId: string): Response {
  return Response.json(
    {
      ok: true,
      request_id: "req_3",
      status: "processing",
      job_id: jobId,
      poll_url: `/api/v2/transcripts/jobs/${jobId}`,
      data: { kind: "transcript_job", video_id: "abc", platform: "youtube" },
    },
    { status: 202 },
  );
}

function processing(jobId: string): Response {
  return Response.json({
    ok: true,
    request_id: "req_4",
    status: "processing",
    job_id: jobId,
    progress: { stage: "queued", percent: 0 },
    data: null,
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("TranscriptFetch credentials", () => {
  it("validates an API key against the balance endpoint and names the account", async () => {
    const result = await credentialValidators.apiKey!(
      { apiKey: "tf_live_test", values: {} },
      {
        fetcher: async (url, init) => {
          expect(url.toString()).toBe("https://transcriptfetch.com/api/v2/me");
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tf_live_test");
          return answer({ kind: "me", user_id: "u_1", credits: 99 }, 0);
        },
      },
    );

    expect(result).toMatchObject({
      profile: { accountId: "transcriptfetch:user:u_1", displayName: "TranscriptFetch u_1" },
      metadata: { validationEndpoint: "/me", creditsRemaining: 99 },
    });
  });

  it("reports a refused key as a field error, not a reconnect prompt", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "wrong", values: {} },
        { fetcher: async () => failure(401, "unauthorized", 2001, "Invalid API key.") },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Invalid API key." });
  });
});

describe("TranscriptFetch actions", () => {
  it("reads the credit balance", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer({ kind: "me", user_id: "u_1", credits: 99 }, 0)),
    );

    const result = await executors["transcriptfetch.get_credits"]!({}, context);

    expect(result).toMatchObject({
      ok: true,
      output: {
        creditsRemaining: 99,
        userId: "u_1",
        meta: { requestId: "req_1", creditsSpent: 0, creditsRemaining: 99 },
      },
    });
  });

  it("asks for the text alone unless timestamps are requested, and passes language and mode on", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(input.toString()).toBe("https://transcriptfetch.com/api/v2/transcripts/video");
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tf_live_test");
        bodies.push(JSON.parse(String(init?.body)));
        return answer({
          kind: "transcript",
          video_id: "LHqil3MUXhk",
          platform: "youtube",
          source: "captions",
          language: "es",
          text: "hola",
        });
      }),
    );

    const first = await executors["transcriptfetch.get_transcript"]!(
      { video: "LHqil3MUXhk", language: "original", mode: "captions" },
      context,
    );
    await executors["transcriptfetch.get_transcript"]!({ video: "LHqil3MUXhk", timestamps: true }, context);

    expect(bodies).toEqual([
      { video: "LHqil3MUXhk", language: "original", mode: "captions", timestamps: false },
      { video: "LHqil3MUXhk", timestamps: true },
    ]);
    expect(first).toMatchObject({
      ok: true,
      output: {
        transcript: { language: "es", text: "hola" },
        meta: { requestId: "req_1", creditsSpent: 1, creditsRemaining: 99 },
      },
    });
  });

  it("polls a queued transcription job until the transcript is ready", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(new URL(input.toString()).pathname);
        if (calls.length === 1) return accepted("asr_abc123");
        if (calls.length === 2) return processing("asr_abc123");
        return Response.json({
          ok: true,
          request_id: "req_5",
          status: "completed",
          job_id: "asr_abc123",
          data: { kind: "transcript", video_id: "abc", platform: "youtube", source: "audio", text: "hello" },
          usage: { credits_spent: 4, balance: 95, bytes: 5 },
        });
      }),
    );

    const pending = executors["transcriptfetch.get_transcript"]!({ video: "abc" }, context);
    await vi.advanceTimersByTimeAsync(8_000);
    const result = await pending;

    expect(calls).toEqual([
      "/api/v2/transcripts/video",
      "/api/v2/transcripts/jobs/asr_abc123",
      "/api/v2/transcripts/jobs/asr_abc123",
    ]);
    expect(result).toMatchObject({
      ok: true,
      output: { transcript: { source: "audio", text: "hello" }, meta: { creditsSpent: 4, creditsRemaining: 95 } },
    });
  });

  it("passes on the error a failed job ends with", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        new URL(input.toString()).pathname === "/api/v2/transcripts/video"
          ? accepted("asr_bad")
          : Response.json({
              ok: false,
              request_id: "req_6",
              status: "failed",
              job_id: "asr_bad",
              error: {
                code: "no_speech",
                number: 4005,
                message: "No speech was found in the audio.",
                docs: "https://transcriptfetch.com/docs/errors/no_speech",
              },
            }),
      ),
    );

    const pending = executors["transcriptfetch.get_transcript"]!({ video: "abc" }, context);
    await vi.advanceTimersByTimeAsync(3_000);
    const result = await pending;

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "No speech was found in the audio." },
    });
  });

  it("gives up on a job that is still running after the wait budget and names it", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        new URL(input.toString()).pathname === "/api/v2/transcripts/video"
          ? accepted("asr_slow")
          : processing("asr_slow"),
      ),
    );

    const pending = executors["transcriptfetch.get_transcript"]!({ video: "abc" }, context);
    await vi.advanceTimersByTimeAsync(125_000);
    const result = await pending;

    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining("asr_slow") } });
  });

  it("does not let a stalled poll outlive the wait budget", async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    let polls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (new URL(input.toString()).pathname === "/api/v2/transcripts/video") {
          return accepted("asr_stalled");
        }
        polls += 1;
        // A poll that never answers: it ends only when the request is aborted.
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }),
    );

    let settledAfterMs = -1;
    const pending = executors["transcriptfetch.get_transcript"]!({ video: "abc" }, context).then((result) => {
      settledAfterMs = Date.now() - startedAt;
      return result;
    });
    await vi.advanceTimersByTimeAsync(150_000);
    const result = await pending;

    expect(polls).toBeGreaterThan(0);
    expect(settledAfterMs).toBeLessThanOrEqual(120_000);
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining("asr_stalled") } });
  });

  it("refuses a job answer that carries no usable job id", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => accepted("../me")),
    );

    const result = await executors["transcriptfetch.get_transcript"]!({ video: "abc" }, context);

    expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
  });

  it("searches with the filters and pages with the cursor", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(input.toString()).toBe("https://transcriptfetch.com/api/v2/transcripts/search");
        expect(JSON.parse(String(init?.body))).toEqual({
          query: "how to tie a tie",
          platform: "youtube",
          duration: "short",
          limit: 3,
          cursor: "c1",
        });
        return answer({
          kind: "video_list",
          source: "search",
          platform: "youtube",
          videos: [{ videoId: "v1", url: "https://www.youtube.com/watch?v=v1", title: "A tie" }],
          next_cursor: "c2",
        });
      }),
    );

    const result = await executors["transcriptfetch.search_videos"]!(
      { query: "how to tie a tie", platform: "youtube", duration: "short", limit: 3, cursor: "c1" },
      context,
    );

    expect(result).toMatchObject({
      ok: true,
      output: { platform: "youtube", videos: [{ videoId: "v1" }], cursor: "c2", hasMore: true, notice: null },
    });
  });

  it("lists a channel and ends the paging when there is no next cursor", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(input.toString()).toBe("https://transcriptfetch.com/api/v2/transcripts/channel");
        expect(JSON.parse(String(init?.body))).toEqual({ channel: "@veritasium", limit: 3 });
        return answer({
          kind: "video_list",
          platform: "youtube",
          videos: [],
          notice: "This channel has no videos.",
          next_cursor: null,
        });
      }),
    );

    const result = await executors["transcriptfetch.list_channel_videos"]!(
      { channel: "@veritasium", limit: 3 },
      context,
    );

    expect(result).toMatchObject({
      ok: true,
      output: { videos: [], cursor: null, hasMore: false, notice: "This channel has no videos." },
    });
  });

  it("lists a playlist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(input.toString()).toBe("https://transcriptfetch.com/api/v2/transcripts/playlist");
        expect(JSON.parse(String(init?.body))).toEqual({ playlist: "PL123" });
        return answer({
          kind: "video_list",
          platform: "youtube",
          videos: [{ videoId: "v1", url: "https://www.youtube.com/watch?v=v1" }],
          next_cursor: "n",
        });
      }),
    );

    const result = await executors["transcriptfetch.list_playlist_videos"]!({ playlist: "PL123" }, context);

    expect(result).toMatchObject({ ok: true, output: { videos: [{ videoId: "v1" }], cursor: "n", hasMore: true } });
  });

  it("refuses a listing answer that is not a list of videos", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer({ kind: "channel_list", channels: [] })),
    );

    const result = await executors["transcriptfetch.search_videos"]!({ query: "x" }, context);

    expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
  });

  it("reports an empty balance as insufficient credit with TranscriptFetch's own message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => failure(402, "insufficient_credits", 2002, "Not enough credits for this request.")),
    );

    const result = await executors["transcriptfetch.get_transcript"]!({ video: "abc" }, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "insufficient_credit", message: "Not enough credits for this request." },
    });
  });

  it("asks for a reconnect when a stored key stops working", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => failure(401, "unauthorized", 2001, "Invalid API key.")),
    );

    const result = await executors["transcriptfetch.get_credits"]!({}, context);

    expect(result).toMatchObject({ ok: false, error: { code: "authorization_failed" } });
  });

  it("keeps TranscriptFetch's message and error block for a video it cannot read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => failure(422, "no_captions", 4101, "This video has no captions.")),
    );

    const result = await executors["transcriptfetch.get_transcript"]!({ video: "abc", mode: "captions" }, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "This video has no captions." },
    });
    expect(JSON.stringify(result)).toContain("4101");
  });

  it("passes TranscriptFetch's Retry-After on a rate-limited answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ ok: false, error: { code: "rate_limited", number: 2101, message: "Slow down." } }),
            {
              status: 429,
              headers: { "content-type": "application/json", "retry-after": "7" },
            },
          ),
      ),
    );

    const result = await executors["transcriptfetch.get_credits"]!({}, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "rate_limited", message: "Slow down.", details: { details: { retryAfterSeconds: 7 } } },
    });
  });

  it("drops segments from a polled job unless timestamps is true", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        new URL(input.toString()).pathname === "/api/v2/transcripts/video"
          ? accepted("asr_seg")
          : Response.json({
              ok: true,
              request_id: "req_7",
              status: "completed",
              job_id: "asr_seg",
              data: {
                kind: "transcript",
                video_id: "abc",
                platform: "youtube",
                source: "audio",
                text: "hello",
                segments: [{ start: 0, duration: 1, text: "hello" }],
              },
              usage: { credits_spent: 1, balance: 98, bytes: 5 },
            }),
      ),
    );

    const without = executors["transcriptfetch.get_transcript"]!({ video: "abc" }, context);
    await vi.advanceTimersByTimeAsync(3_000);
    const withSegments = executors["transcriptfetch.get_transcript"]!({ video: "abc", timestamps: true }, context);
    await vi.advanceTimersByTimeAsync(3_000);

    const first = await without;
    const second = await withSegments;
    expect(first).toMatchObject({ ok: true, output: { transcript: { text: "hello" } } });
    expect(JSON.stringify(first)).not.toContain("segments");
    expect(second).toMatchObject({ ok: true, output: { transcript: { segments: [{ start: 0, text: "hello" }] } } });
  });

  it("keeps the status of an error whose body is not JSON", async () => {
    const fetch = vi.fn<() => Promise<Response>>();
    fetch.mockResolvedValueOnce(new Response("<html>Unauthorized</html>", { status: 401 }));
    fetch.mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }));
    vi.stubGlobal("fetch", fetch);

    const refused = await executors["transcriptfetch.get_credits"]!({}, context);
    const limited = await executors["transcriptfetch.get_credits"]!({}, context);

    expect(refused).toMatchObject({ ok: false, error: { code: "authorization_failed" } });
    expect(limited).toMatchObject({ ok: false, error: { code: "rate_limited" } });
  });
});
