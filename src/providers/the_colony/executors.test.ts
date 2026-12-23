import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors, proxy } from "./executors.ts";

const tokenResponse = () => Response.json({ access_token: "session-token" });

function validate(fetcher: typeof fetch, signal?: AbortSignal) {
  return credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher, signal });
}

function executionContext(signal?: AbortSignal): ExecutionContext {
  return {
    signal,
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "test-key",
      values: {},
      profile: { accountId: "user-1", displayName: "Test", grantedScopes: [] },
      metadata: {},
    }),
  };
}

function runProxy(fetcher: typeof fetch, signal?: AbortSignal) {
  vi.stubGlobal("fetch", fetcher);
  return proxy({ endpoint: "/users/me", method: "GET" }, executionContext(signal));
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

/** A response whose body aborts the caller while it is being read. */
function abortingResponse(controller: AbortController, status: number) {
  const body = new ReadableStream({
    pull(stream) {
      controller.abort();
      stream.error(controller.signal.reason);
    },
  });
  return new Response(body, { status });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the_colony request error handling", () => {
  it.each([
    [401, 400],
    [403, 400],
    [429, 429],
    [503, 503],
  ])("maps a non-JSON %i token response to %i and keeps its text", async (upstreamStatus, status) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("<html>upstream error</html>", { status: upstreamStatus }));

    await expect(validate(fetcher)).rejects.toMatchObject({ status, message: "<html>upstream error</html>" });
  });

  it("keeps the status and text of a non-JSON API error after the token exchange", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(new Response("slow down", { status: 429 }));

    await expect(validate(fetcher)).rejects.toMatchObject({ status: 429, message: "slow down" });
  });

  it("reports a non-JSON 429 from an action as rate limited", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(tokenResponse())
        .mockResolvedValueOnce(new Response("slow down", { status: 429 })),
    );

    await expect(executors["the_colony.get_me"]!({}, executionContext())).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", message: "slow down" },
    });
  });

  it("reads the message of a JSON error body", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ detail: "Invalid API key" }, { status: 401 }));

    await expect(validate(fetcher)).rejects.toMatchObject({ status: 400, message: "Invalid API key" });
  });

  it("falls back to the status when the error body is empty", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 500 }));

    await expect(validate(fetcher)).rejects.toMatchObject({
      status: 500,
      message: "The Colony request failed with status 500",
    });
  });

  it("rejects a successful response that is not JSON", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("<html>maintenance</html>"));

    await expect(validate(fetcher)).rejects.toMatchObject({
      status: 502,
      message: "The Colony returned invalid JSON",
    });
  });

  it("maps network failures to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(validate(fetcher)).rejects.toMatchObject({
      status: 502,
      message: "The Colony request failed: fetch failed",
    });
  });

  it("maps a caller abort to 504", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(validate(fetcher, controller.signal)).rejects.toMatchObject({
      status: 504,
      message: "The Colony request timed out",
    });
  });

  it.each([200, 500])("reports 504 when the caller aborts while a %i body is read", async (status) => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(abortingResponse(controller, status));

    await expect(validate(fetcher, controller.signal)).rejects.toMatchObject({
      status: 504,
      message: "The Colony request timed out",
    });
  });

  it("times out a stalled request", async () => {
    vi.useFakeTimers();
    const assertion = expect(validate(stalledFetch())).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });
});

describe("the_colony proxy token exchange", () => {
  it("exchanges the API key and forwards the session token", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(Response.json({ id: "user-1" }));

    await expect(runProxy(fetcher)).resolves.toMatchObject({ ok: true, response: { data: { id: "user-1" } } });

    const [tokenUrl, tokenInit] = fetcher.mock.calls[0]!;
    expect(String(tokenUrl)).toBe("https://thecolony.cc/api/v1/auth/token");
    expect(tokenInit?.body).toBe(JSON.stringify({ api_key: "test-key" }));
    const headers = new Headers(fetcher.mock.calls[1]![1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer session-token");
    expect(headers.get("accept")).toBe("application/json");
  });

  it("keeps the status and text of a non-JSON token error", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("slow down", { status: 429 }));

    await expect(runProxy(fetcher)).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", message: "slow down" },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("stops the token exchange when the caller aborts", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(runProxy(fetcher, controller.signal)).resolves.toMatchObject({
      ok: false,
      error: { message: "The Colony request timed out" },
    });
  });

  it("times out a stalled token exchange", async () => {
    vi.useFakeTimers();
    const assertion = expect(runProxy(stalledFetch())).resolves.toMatchObject({
      ok: false,
      error: { message: "The Colony request timed out" },
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });
});
