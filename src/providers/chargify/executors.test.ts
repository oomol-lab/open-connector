import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

function createContext(siteUrl = "https://acme.chargify.com"): ExecutionContext {
  const credential: ResolvedCredential = {
    authType: "api_key",
    apiKey: "test-key",
    values: { siteUrl },
    metadata: {},
    profile: { accountId: "chargify:1", displayName: "Maxio", grantedScopes: [] },
  };
  return { getCredential: async () => credential } as unknown as ExecutionContext;
}

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("chargify provider executors", () => {
  it("rejects a site URL without a scheme as invalid input", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-key", values: { siteUrl: "acme.chargify.com" } },
        { fetcher: vi.fn() },
      ),
    ).rejects.toMatchObject({ status: 400, message: "siteUrl must be an official Maxio site URL" });
  });

  it("preserves non-JSON error bodies from actions", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Too many requests", { status: 429 })),
    );

    const result = await executors["chargify.list_customers"]!({}, createContext());

    expect(result).toMatchObject({ ok: false, error: { message: "Too many requests" } });
  });

  it("maps validation errors and keeps a non-JSON body", async () => {
    const fetcher = vi.fn(async () => new Response("HTTP Basic: Access denied.", { status: 401 }));

    await expect(
      credentialValidators.apiKey!({ apiKey: "bad", values: { siteUrl: "https://acme.chargify.com" } }, { fetcher }),
    ).rejects.toMatchObject({ status: 400, message: "HTTP Basic: Access denied." });
  });

  it("maps network failures and timeouts from validation", async () => {
    const input = { apiKey: "test-key", values: { siteUrl: "https://acme.chargify.com" } };
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const slow = vi.fn(async () => {
      throw new DOMException("aborted", "TimeoutError");
    });

    await expect(credentialValidators.apiKey!(input, { fetcher: offline })).rejects.toMatchObject({
      status: 502,
      message: "Maxio request failed: fetch failed",
    });
    await expect(credentialValidators.apiKey!(input, { fetcher: slow })).rejects.toMatchObject({
      status: 504,
      message: "Maxio request timed out",
    });
  });

  it("rejects invalid JSON instead of returning an empty customer list", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("invalid JSON")));

    const result = await executors["chargify.list_customers"]!({}, createContext());

    expect(result).toMatchObject({ ok: false, error: { details: { status: 502 } } });
  });

  it("does not return an empty customer list when the response stream times out", async () => {
    const response = new Response();
    vi.spyOn(response, "json").mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const result = await executors["chargify.list_customers"]!({}, createContext());

    expect(result).toMatchObject({ ok: false, error: { details: { status: 504 } } });
  });

  it("reports a timeout while reading a success body instead of an empty result", async () => {
    const abort = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const body = new ReadableStream({
          pull(controller) {
            abort.abort(new DOMException("aborted", "TimeoutError"));
            controller.error(abort.signal.reason);
          },
        });
        return new Response(body, { status: 200 });
      }),
    );

    const result = await executors["chargify.list_customers"]!({}, { ...createContext(), signal: abort.signal });

    expect(result).toMatchObject({ ok: false, error: { message: "Maxio request timed out" } });
  });
});
