import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderDispatchRequestError } from "../provider-runtime.ts";
import { microsoftGraphBatch } from "./microsoft-graph-batch.ts";

const accessToken = "test-token";

function run(fetcher: typeof fetch, count = 1, signal?: AbortSignal) {
  return microsoftGraphBatch(
    { accessToken, fetcher, signal },
    Array.from({ length: count }, (_, i) => ({ method: "DELETE", url: "/me/messages/" + i })),
    (result) => result,
  );
}

describe("Graph batch deadlines", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function slowGraph(ms: number) {
    return vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          const { requests } = JSON.parse(String(init?.body)) as { requests: { id: string }[] };
          const timer = setTimeout(() => {
            resolve(Response.json({ responses: requests.map(({ id }) => ({ id, status: 204 })) }));
          }, ms);
          const signal = init?.signal;
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(signal.reason);
            },
            { once: true },
          );
        }),
    );
  }

  it("allows 25 sequential envelopes to use more than one request timeout", async () => {
    const fetcher = slowGraph(2_000);
    const pending = run(fetcher, 500);
    await vi.advanceTimersByTimeAsync(50_000);
    const results = await pending;
    expect(fetcher).toHaveBeenCalledTimes(25);
    expect(results.filter((row) => row.status === 204)).toHaveLength(500);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds the whole batch at five minutes and distinguishes in-flight and unsent writes", async () => {
    const fetcher = slowGraph(24_000);
    const pending = run(fetcher, 500);
    await vi.advanceTimersByTimeAsync(300_000);
    const results = await pending;
    expect(fetcher).toHaveBeenCalledTimes(13);
    expect(results[239]?.status).toBe(204);
    expect(results[240]).toEqual({ code: "UnknownBatchResult" });
    expect(results[260]).toEqual({ code: "NotAttempted" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the per-request timeout and never retries an interrupted write", async () => {
    const fetcher = slowGraph(31_000);
    const pending = run(fetcher, 41);
    await vi.advanceTimersByTimeAsync(30_000);
    const results = await pending;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(results[0]).toEqual({ code: "UnknownBatchResult" });
    expect(results[20]).toEqual({ code: "NotAttempted" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("propagates caller cancellation in the second envelope without submitting a third", async () => {
    const controller = new AbortController();
    const fetcher = slowGraph(2_000);
    const pending = run(fetcher, 41, controller.signal);
    await vi.advanceTimersByTimeAsync(2_500);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ status: 504 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Microsoft Graph JSON batching", () => {
  it("chunks requests and matches out-of-order responses by id", async () => {
    const sizes: number[] = [];
    const output = await run(async (url, init) => {
      expect(String(url)).toBe("https://graph.microsoft.com/v1.0/$batch");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-token");
      const { requests } = JSON.parse(String(init?.body)) as { requests: { id: string; url: string }[] };
      sizes.push(requests.length);
      return Response.json({ responses: requests.reverse().map(({ id, url }) => ({ id, status: 200, body: url })) });
    }, 41);
    expect(sizes).toEqual([20, 20, 1]);
    expect(output.map(({ body }) => body)).toEqual(Array.from({ length: 41 }, (_, i) => "/me/messages/" + i));
  });

  it("validates every relative URL before issuing the first request", async () => {
    const fetcher = vi.fn();
    for (const url of ["https://example.org", "//example.org", "/me/%2e%2e/users", "/me/a%2F..%2Fusers"]) {
      await expect(
        microsoftGraphBatch({ accessToken, fetcher }, [{ method: "GET", url }], () => null),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("retries only throttled rows and keeps successes and failures", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          responses: [
            { id: "1", status: 204 },
            { id: "2", status: 429, headers: { "Retry-After": "0" } },
            { id: "3", status: 503, headers: { "retry-after": "8" }, body: { error: { code: "Unavailable" } } },
          ],
        }),
      )
      .mockResolvedValueOnce(Response.json({ responses: [{ id: "2", status: 204 }] }));
    const output = await run(fetcher, 3);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
      requests: [{ id: "2", method: "DELETE", url: "/me/messages/1" }],
    });
    expect(output).toMatchObject([
      { status: 204 },
      { status: 204 },
      { status: 503, code: "Unavailable", retryAfterSeconds: 8 },
    ]);
  });

  it("caps throttling retries and stops before a long backoff", async () => {
    for (const [seconds, attempts] of [
      ["0", 3],
      ["45", 1],
    ] as const) {
      const fetcher = vi.fn(async () =>
        Response.json({ responses: [{ id: "1", status: 429, headers: { "Retry-after": seconds } }] }),
      );
      const output = await run(fetcher);
      expect(output).toMatchObject([{ status: 429, retryAfterSeconds: Number(seconds) }]);
      expect(fetcher).toHaveBeenCalledTimes(attempts);
    }
  });

  it("retries a throttled read-only envelope but not a dispatch denial", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(Response.json({ responses: [{ id: "1", status: 200, body: { id: "a" } }] }));
    const read = (fetcher: typeof fetch) =>
      microsoftGraphBatch({ accessToken, fetcher }, [{ method: "GET", url: "/me/messages/a" }], (result) => result);
    expect(await read(fetcher)).toMatchObject([{ status: 200, body: { id: "a" } }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const denied = vi.fn(async () => {
      throw new ProviderDispatchRequestError(0);
    });
    await expect(read(denied)).rejects.toMatchObject({ status: 429 });
    expect(denied).toHaveBeenCalledTimes(1);
  });

  it("does not replay missing, duplicated or malformed replies", async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        responses: [
          { id: "2", status: 204 },
          { id: "2", status: 429 },
          { id: "3", status: "204" },
          { id: "4", status: 204 },
        ],
      }),
    );
    const output = await run(fetcher, 4);
    expect(output).toMatchObject([
      { code: "UnknownBatchResult" },
      { code: "UnknownBatchResult" },
      { code: "UnknownBatchResult" },
      { status: 204 },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("preserves previous results across a transport error and identifies unsent requests", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ responses: [{ id: "1", status: 204 }] }))
      .mockRejectedValueOnce(new Error("connection lost"));
    const output = await run(fetcher, 41);
    expect(output[0]).toMatchObject({ status: 204 });
    expect(output[20]).toEqual({ code: "UnknownBatchResult" });
    expect(output[40]).toEqual({ code: "NotAttempted" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("propagates authorization errors for a rejected first envelope", async () => {
    await expect(run(async () => new Response(null, { status: 401 }))).rejects.toMatchObject({ status: 401 });
  });

  it("does not dispatch after cancellation", async () => {
    const fetcher = vi.fn();
    await expect(run(fetcher, 1, AbortSignal.abort())).rejects.toMatchObject({ status: 504 });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
