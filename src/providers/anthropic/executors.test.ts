import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { credentialValidators, executors } from "./executors.ts";

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "sk-ant-test",
      values: {},
      profile: { accountId: "anthropic:test", displayName: "Anthropic test", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("anthropic executors fetch error handling", () => {
  it("maps network fetch failures to 502 provider_error instead of internal_error", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["anthropic.list_models"]!({}, createContext());

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provider_error");
      expect(result.error.details).toMatchObject({ status: 502 });
    }
  });

  it("maps aborted fetch requests to 504 provider_error", async () => {
    const controller = new AbortController();
    controller.abort();
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(abortError);
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["anthropic.list_models"]!({}, createContext(controller.signal));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provider_error");
      expect(result.error.message).toBe("Anthropic request timed out");
      expect(result.error.details).toMatchObject({ status: 504 });
    }
  });

  it("wraps fetch failures in ProviderRequestError during credential validation", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(credentialValidators.apiKey!({ apiKey: "sk-ant-test" }, { fetcher })).rejects.toMatchObject({
      status: 502,
      message: "Anthropic request failed: fetch failed",
    });

    const controller = new AbortController();
    controller.abort();
    const abortFetcher = vi.fn<typeof fetch>().mockRejectedValue(new DOMException("aborted", "AbortError"));

    await expect(
      credentialValidators.apiKey!({ apiKey: "sk-ant-test" }, { fetcher: abortFetcher, signal: controller.signal }),
    ).rejects.toBeInstanceOf(ProviderRequestError);
  });
});
