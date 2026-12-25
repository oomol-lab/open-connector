import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executors, proxy } from "./executors.ts";

const emptyFeed =
  "<feed><opensearch:totalResults>0</opensearch:totalResults><opensearch:startIndex>0</opensearch:startIndex><opensearch:itemsPerPage>0</opensearch:itemsPerPage></feed>";
const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "arXiv request timed out", details: { status: 504 } },
};

let now = Date.now();

function search(query: string, signal?: AbortSignal) {
  return executors["arxiv.search_papers"]!({ query }, { signal } as unknown as ExecutionContext);
}

/** Settle only when the request signal aborts, like a stalled upstream. */
function stalledFetch() {
  return vi.fn(async (_url: unknown, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
  });
}

beforeEach(() => {
  // The request queue is module state: start each test well past the slot the previous one reserved.
  now += 60_000;
  vi.useFakeTimers({ now });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("arxiv provider executors", () => {
  it("holds the shared slot until the proxy body is read", async () => {
    const body = new TransformStream<Uint8Array>();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(body.readable))
      .mockResolvedValueOnce(new Response(emptyFeed));
    vi.stubGlobal("fetch", fetch);
    const first = proxy({ method: "GET", endpoint: "/query" }, { getCredential: async () => undefined });
    await vi.advanceTimersByTimeAsync(1);
    const next = search("next");
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetch).toHaveBeenCalledTimes(1);
    await body.writable.close();
    await expect(first).resolves.toMatchObject({ ok: true });
    await expect(next).resolves.toMatchObject({ ok: true });
  });

  it("rejects queued requests while cancellation is overdue and recovers after close", async () => {
    const closing = Promise.withResolvers<Response>();
    const fetch = vi.fn().mockReturnValueOnce(closing.promise).mockResolvedValueOnce(new Response(emptyFeed));
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    const first = search("first", controller.signal);
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await expect(first).resolves.toMatchObject(timedOut);
    const next = search("next");
    await vi.advanceTimersByTimeAsync(3001);
    await expect(next).resolves.toMatchObject({ ok: false, error: { details: { status: 503 } } });
    expect(fetch).toHaveBeenCalledTimes(1);
    closing.resolve(new Response(emptyFeed));
    await vi.advanceTimersByTimeAsync(1);
    await expect(search("retry")).resolves.toMatchObject({ ok: true });
  });

  it("drops cancelled searches from the queue instead of delaying the next one", async () => {
    const queries: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        queries.push(new URL(url).searchParams.get("search_query"));
        return new Response(emptyFeed);
      }),
    );
    const controller = new AbortController();

    const first = search("first");
    const cancelled = ["a", "b", "c"].map((query) => search(query, controller.signal));
    const next = search("next");
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await expect(Promise.all(cancelled)).resolves.toMatchObject([timedOut, timedOut, timedOut]);
    await vi.advanceTimersByTimeAsync(2_499);
    expect(queries).toEqual(["first"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(queries).toEqual(["first", "next"]);

    await expect(first).resolves.toMatchObject({ ok: true });
    await expect(next).resolves.toMatchObject({ ok: true });
  });

  it("aborts the request in flight when the caller cancels", async () => {
    const fetch = stalledFetch();
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();

    const result = search("stalled", controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledOnce();
    controller.abort();

    await expect(result).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when arXiv does not answer within 30 seconds", async () => {
    vi.stubGlobal("fetch", stalledFetch());

    const result = Promise.race([search("stalled"), new Promise((resolve) => setTimeout(resolve, 31_000, "pending"))]);
    await vi.advanceTimersByTimeAsync(31_000);

    await expect(result).resolves.toMatchObject(timedOut);
  });
});
