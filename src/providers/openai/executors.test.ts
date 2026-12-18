import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "sk-test-key",
  values: { apiKey: "sk-test-key" },
  metadata: {},
  profile: { accountId: "openai", displayName: "OpenAI API Key", grantedScopes: [] },
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    signal,
    getCredential: async () => apiKeyCredential,
  } as unknown as ExecutionContext;
}

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("openai provider executors", () => {
  it("preserves non-JSON error response bodies instead of failing on a consumed stream", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("502 Bad Gateway from upstream proxy", {
          status: 502,
          headers: { "content-type": "text/plain" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["openai.list_models"]!({}, createContext());

    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "502 Bad Gateway from upstream proxy",
      },
    });
  });

  it("extracts structured JSON error messages and falls back on empty bodies", async () => {
    const jsonFetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: "Incorrect API key provided" } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", jsonFetcher);

    const jsonResult = await executors["openai.list_models"]!({}, createContext());
    expect(jsonResult).toMatchObject({
      ok: false,
      error: {
        message: "Incorrect API key provided",
      },
    });

    const emptyFetcher = vi.fn(async () => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", emptyFetcher);

    const emptyResult = await executors["openai.list_models"]!({}, createContext());
    expect(emptyResult).toMatchObject({
      ok: false,
      error: {
        message: "openai request failed with 500",
      },
    });
  });

  it("forwards context.signal to fetcher for JSON actions", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | null | undefined;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenSignal = init?.signal;
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", fetcher);

    await executors["openai.list_models"]!({}, createContext(controller.signal));

    expect(fetcher).toHaveBeenCalledOnce();
    expect(seenSignal).toBe(controller.signal);
  });

  it("forwards context.signal to fetcher for raw actions (create_speech)", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | null | undefined;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenSignal = init?.signal;
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    });
    vi.stubGlobal("fetch", fetcher);

    await executors["openai.create_speech"]!(
      { model: "tts-1", voice: "alloy", input: "hello" },
      createContext(controller.signal),
    );

    expect(fetcher).toHaveBeenCalledOnce();
    expect(seenSignal).toBe(controller.signal);
  });

  it("forwards signal to fetcher during API key credential validation", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | null | undefined;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenSignal = init?.signal;
      return Response.json({ data: [{ id: "gpt-4o" }] });
    });

    const result = await credentialValidators.apiKey!(
      { apiKey: "sk-test-key", values: {} },
      { fetcher, signal: controller.signal },
    );

    expect(result).toMatchObject({ metadata: { availableModels: ["gpt-4o"] } });
    expect(seenSignal).toBe(controller.signal);
  });

  it("throws ProviderRequestError when non-JSON error occurs during credential validation", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("Service Temporarily Unavailable", {
          status: 503,
          headers: { "content-type": "text/plain" },
        }),
    );

    await expect(credentialValidators.apiKey!({ apiKey: "sk-test-key", values: {} }, { fetcher })).rejects.toThrow(
      ProviderRequestError,
    );

    await expect(
      credentialValidators.apiKey!({ apiKey: "sk-test-key", values: {} }, { fetcher }),
    ).rejects.toMatchObject({
      status: 502,
      message: "Service Temporarily Unavailable",
    });
  });
});
