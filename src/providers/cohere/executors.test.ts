import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { credentialValidators, executors } from "./executors.ts";

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "cohere-test-key",
      values: {},
      profile: { accountId: "cohere:test", displayName: "Cohere test", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("cohere executors fetch error handling", () => {
  it("maps network fetch failures in coherePost to 502 provider_error", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["cohere.chat"]!(
      { model: "command-r-plus", messages: [{ role: "user", content: "hi" }] },
      createContext(),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error?.code).toBe("provider_error");
      expect(result.error?.details).toMatchObject({ status: 502 });
    }
  });

  it("maps aborted fetch requests in coherePost to 504 provider_error", async () => {
    const controller = new AbortController();
    controller.abort();
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(abortError);
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["cohere.chat"]!(
      { model: "command-r-plus", messages: [{ role: "user", content: "hi" }] },
      createContext(controller.signal),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error?.code).toBe("provider_error");
      expect(result.error?.message).toBe("Cohere request timed out");
      expect(result.error?.details).toMatchObject({ status: 504 });
    }
  });

  it("wraps fetch failures in cohereGet during credential validation", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(
      credentialValidators.apiKey!({ apiKey: "cohere-test-key", values: {} }, { fetcher }),
    ).rejects.toMatchObject({
      status: 502,
      message: "Cohere request failed: fetch failed",
    });

    const controller = new AbortController();
    controller.abort();
    const abortFetcher = vi.fn<typeof fetch>().mockRejectedValue(new DOMException("aborted", "AbortError"));

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "cohere-test-key", values: {} },
        { fetcher: abortFetcher, signal: controller.signal },
      ),
    ).rejects.toBeInstanceOf(ProviderRequestError);
  });

  it.each([200, 429])("maps timeouts reading an HTTP %i body to 504", async (status) => {
    const body = new ReadableStream({
      pull(controller) {
        controller.error(new DOMException("timed out", "TimeoutError"));
      },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));

    await expect(credentialValidators.apiKey!({ apiKey: "test", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 504,
    });
  });

  it("does not time out a generation that takes longer than 30 seconds", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          setTimeout(() => resolve(Response.json({ id: "chat_1" })), 31_000);
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const pending = executors["cohere.chat"]!(
      { model: "command-r-plus", messages: [{ role: "user", content: "hi" }] },
      createContext(),
    );
    await vi.advanceTimersByTimeAsync(31_000);

    expect(await pending).toMatchObject({ ok: true, output: { id: "chat_1" } });
  });
});
