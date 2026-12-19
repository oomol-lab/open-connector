import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "test-spyfu-key",
  values: { apiKey: "test-spyfu-key" },
  metadata: {},
  profile: { accountId: "spyfu:yfu-key", displayName: "SpyFu API Key", grantedScopes: [] },
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    signal,
    getCredential: async () => apiKeyCredential,
  } as unknown as ExecutionContext;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("spyfu executors", () => {
  it("preserves 401 status and message on non-JSON error responses", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("Unauthorized: invalid API key", {
          status: 401,
          headers: { "content-type": "text/plain" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["spyfu.get_monthly_usage"]({ usageMonth: "2026-01" }, createContext());

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("authorization_failed");
    expect(result.error?.details).toMatchObject({ status: 401 });
    expect(result.error?.message).toContain("Unauthorized: invalid API key");
  });

  it("preserves 429 status and message on non-JSON rate-limit responses", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("<html>Rate limit exceeded</html>", {
          status: 429,
          headers: { "content-type": "text/html" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["spyfu.get_monthly_usage"]({ usageMonth: "2026-01" }, createContext());

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("rate_limited");
    expect(result.error?.details).toMatchObject({ status: 429 });
    expect(result.error?.message).toContain("<html>Rate limit exceeded</html>");
  });

  it("preserves validation error status on non-JSON 401 responses", async () => {
    const fetcher: typeof fetch = async () =>
      new Response("Invalid credentials", {
        status: 401,
        headers: { "content-type": "text/plain" },
      });

    await expect(credentialValidators.apiKey!({ apiKey: "bad-key", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 400,
      message: "Invalid credentials",
    });
  });

  it("maps TimeoutError to 504 instead of 502", async () => {
    const fetcher = vi.fn(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["spyfu.get_monthly_usage"]({ usageMonth: "2026-01" }, createContext());

    expect(result.ok).toBe(false);
    expect(result.error?.details).toMatchObject({ status: 504 });
    expect(result.error?.message).toBe("SpyFu request timed out");
  });

  it("forwards caller AbortSignal to upstream fetch for actions and validation", async () => {
    const controller = new AbortController();
    let actionSignalAborted = false;
    const actionFetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      actionSignalAborted = init?.signal?.aborted === true;
      throw init?.signal?.reason ?? new DOMException("Aborted", "AbortError");
    });
    vi.stubGlobal("fetch", actionFetcher);

    controller.abort(new DOMException("Caller cancelled", "AbortError"));
    const result = await executors["spyfu.get_monthly_usage"](
      { usageMonth: "2026-01" },
      createContext(controller.signal),
    );

    expect(actionSignalAborted).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.error?.details).toMatchObject({ status: 504 });
    expect(result.error?.message).toBe("SpyFu request timed out");

    let validateSignalAborted = false;
    const validateFetcher: typeof fetch = async (_url, init) => {
      validateSignalAborted = init?.signal?.aborted === true;
      throw init?.signal?.reason ?? new DOMException("Aborted", "AbortError");
    };

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-spyfu-key", values: {} },
        { fetcher: validateFetcher, signal: controller.signal },
      ),
    ).rejects.toBeInstanceOf(ProviderRequestError);
    expect(validateSignalAborted).toBe(true);
  });

  it("returns 502 when a 200 OK response contains invalid JSON", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("not-json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["spyfu.get_monthly_usage"]({ usageMonth: "2026-01" }, createContext());

    expect(result.ok).toBe(false);
    expect(result.error?.details).toMatchObject({ status: 502 });
    expect(result.error?.message).toBe("SpyFu returned invalid JSON");
  });
});
