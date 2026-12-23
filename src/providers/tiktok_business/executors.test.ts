import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";
import { validateTikTokBusinessCredential } from "./runtime.ts";

describe("TikTok Business credentials", () => {
  it("validates OAuth with user info and does not list advertisers", async () => {
    const requestedUrls: string[] = [];
    const result = await credentialValidators.oauth2!(
      {
        authType: "oauth2",
        accessToken: "tiktok-access-token",
        tokenType: "Bearer",
        profile: { accountId: "oauth2", displayName: "OAuth Credential", grantedScopes: [] },
        metadata: { scope: "advertiser.read" },
      },
      {
        fetcher: async (url, init) => {
          requestedUrls.push(url.toString());
          expect(new Headers(init?.headers).get("access-token")).toBe("tiktok-access-token");
          return Response.json({
            code: 0,
            data: {
              core_user_id: "user-1",
              display_name: "Ada",
              email: "ada@example.com",
            },
          });
        },
      },
    );

    expect(requestedUrls).toEqual(["https://business-api.tiktok.com/open_api/v1.3/user/info/"]);
    expect(result).toMatchObject({
      profile: { accountId: "user-1", displayName: "Ada" },
      grantedScopes: ["advertiser.read"],
      metadata: { coreUserId: "user-1", email: "ada@example.com" },
    });
  });
});

it.each([
  [40100, 429, "rate_limited"],
  [40001, 403, "provider_error"],
  [40102, 401, "authorization_failed"],
  [40002, 400, "invalid_input"],
  [99999, 502, "provider_error"],
] as const)("maps business error %i without relying on HTTP 200", async (code, status, kind) => {
  await expect(
    validateTikTokBusinessCredential({ accessToken: "key", metadata: {} }, async () =>
      Response.json({ code, message: "denied" }),
    ),
  ).rejects.toMatchObject({ status, code: kind, message: "denied" });
});
it.each([401, 403, 503])("preserves non-JSON HTTP %i without prompting reconnect", async (status) => {
  await expect(
    validateTikTokBusinessCredential(
      { accessToken: "key", metadata: {} },
      async () => new Response("denied", { status }),
    ),
  ).rejects.toMatchObject({ status, code: "provider_error" });
});

describe("TikTok Business request cancellation", () => {
  const credential: ResolvedCredential = {
    authType: "api_key",
    apiKey: "key",
    values: { apiKey: "key" },
    metadata: {},
    profile: { accountId: "user-1", displayName: "Ada", grantedScopes: [] },
  };

  function createContext(signal?: AbortSignal): ExecutionContext {
    return { signal, getCredential: async () => credential } as unknown as ExecutionContext;
  }

  /** A fetch that only settles when the request signal aborts, like a stalled upstream. */
  function stalledFetch(onCall: () => void): typeof fetch {
    return async (_url, init) => {
      const signal = init?.signal;
      if (!signal) return Response.json({ code: 0, data: { core_user_id: "user-1" } });
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        onCall();
      });
    };
  }

  /** A response whose body fails because the caller aborts while it is being read. */
  function abortedBodyResponse(controller: AbortController, status: number): Response {
    const body = new ReadableStream({
      pull(stream) {
        controller.abort();
        stream.error(controller.signal.reason);
      },
    });
    return new Response(body, { status });
  }

  beforeEach(() => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setDefaultGuardedFetchDnsLookup(null);
  });

  it.each([
    ["list_advertisers", {}],
    ["list_gmv_max_stores", { advertiserId: "1" }],
  ])("reports a timeout when the caller aborts %s", async (action, input) => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      stalledFetch(() => controller.abort()),
    );

    const result = await executors[`tiktok_business.${action}`]!(input, createContext(controller.signal));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "tiktok business request timed out", details: { status: 504 } },
    });
  });

  it("times out a stalled request without a caller signal", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      stalledFetch(() => {}),
    );

    const pending = executors["tiktok_business.list_advertisers"]!({}, createContext());
    await vi.advanceTimersByTimeAsync(30_000);

    expect(await pending).toMatchObject({ ok: false, error: { message: "tiktok business request timed out" } });
  });

  it.each([200, 503])("reports 504 when the caller aborts while an HTTP %i body is read", async (status) => {
    const controller = new AbortController();

    await expect(
      validateTikTokBusinessCredential(
        { accessToken: "key", metadata: {} },
        async () => abortedBodyResponse(controller, status),
        controller.signal,
      ),
    ).rejects.toMatchObject({ status: 504, message: "tiktok business request timed out" });
  });

  it("forwards the caller signal during OAuth credential validation", async () => {
    const controller = new AbortController();

    await expect(
      credentialValidators.oauth2!(
        { authType: "oauth2", accessToken: "key", tokenType: "Bearer", profile: credential.profile, metadata: {} },
        { fetcher: stalledFetch(() => controller.abort()), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504 });
  });

  it("forwards the caller signal during API key credential validation", async () => {
    const controller = new AbortController();

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "key", values: {} },
        { fetcher: stalledFetch(() => controller.abort()), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504 });
  });

  it("maps a network failure to 502", async () => {
    await expect(
      validateTikTokBusinessCredential({ accessToken: "key", metadata: {} }, async () => {
        throw new TypeError("fetch failed");
      }),
    ).rejects.toMatchObject({ status: 502, message: "tiktok business request failed: fetch failed" });
  });
});
