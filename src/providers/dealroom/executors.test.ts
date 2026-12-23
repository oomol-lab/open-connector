import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators } from "./executors.ts";

function validate(fetcher: typeof fetch, signal?: AbortSignal) {
  return credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher, signal });
}

/** A fetch that only settles when the request signal aborts, like a stalled upstream. */
function stalledFetch(onCall?: () => void) {
  return vi.fn<typeof fetch>(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        onCall?.();
      }),
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("dealroom request error handling", () => {
  it.each([
    [401, 401],
    [403, 401],
    [429, 429],
    [503, 502],
  ])("maps a non-JSON %i response to %i and keeps its body", async (upstreamStatus, status) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("<html>upstream error</html>", { status: upstreamStatus }));

    await expect(validate(fetcher)).rejects.toMatchObject({
      status,
      message: "Dealroom request failed",
      details: "<html>upstream error</html>",
    });
  });

  it("keeps JSON error bodies as details", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ message: "Invalid API key" }, { status: 401 }));

    await expect(validate(fetcher)).rejects.toMatchObject({
      status: 401,
      message: "Dealroom request failed",
      details: { message: "Invalid API key" },
    });
  });

  it.each(["", "<html>maintenance</html>"])("rejects a successful response with body %j", async (body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));

    await expect(validate(fetcher)).rejects.toMatchObject({ status: 502 });
  });

  it("maps network failures to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(validate(fetcher)).rejects.toMatchObject({
      status: 502,
      message: "Dealroom request failed: fetch failed",
    });
  });

  it("maps a caller abort to 504", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(validate(fetcher, controller.signal)).rejects.toMatchObject({
      status: 504,
      message: "Dealroom request timed out",
    });
  });

  it.each([200, 500])("reports 504 when the caller aborts while a %i body is read", async (status) => {
    const controller = new AbortController();
    const body = new ReadableStream({
      pull(stream) {
        controller.abort();
        stream.error(controller.signal.reason);
      },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));

    await expect(validate(fetcher, controller.signal)).rejects.toMatchObject({
      status: 504,
      message: "Dealroom request timed out",
    });
  });

  it("times out a stalled request", async () => {
    vi.useFakeTimers();
    const assertion = expect(validate(stalledFetch())).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });
});
