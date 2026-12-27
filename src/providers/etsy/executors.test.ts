import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";
import { oauth } from "./oauth.ts";

const oauthCredential: ResolvedCredential = {
  authType: "oauth2",
  accessToken: "etsy_access_token",
  refreshToken: "etsy_refresh_token",
  tokenType: "Bearer",
  providerSecret: { clientId: "etsy_client_id", sharedSecret: "etsy_shared_secret" },
  metadata: { scope: "shops_r listings_r" },
  profile: { accountId: "123", displayName: "Etsy Shop", grantedScopes: ["shops_r", "listings_r"] },
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    signal,
    getCredential: async () => oauthCredential,
  } as unknown as ExecutionContext;
}

/** A fetch that only settles when the request signal aborts, like a stalled upstream. */
function stalledFetch(onCall: () => void) {
  return vi.fn(async (_url: unknown, init?: RequestInit) => {
    const signal = init?.signal;
    if (!signal) return Response.json({});
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      onCall();
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("etsy provider abort signal forwarding", () => {
  it("aborts an action request when the caller signal aborts", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      stalledFetch(() => controller.abort()),
    );

    const result = await executors["etsy.get_me"]!({}, createContext(controller.signal));

    expect(result).toMatchObject({ ok: false, error: { message: "Etsy request timed out" } });
  });

  it("forwards the caller signal during oauth2 credential validation", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(
      credentialValidators.oauth2!(oauthCredential, {
        fetcher: fetcher as typeof fetch,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ status: 504 });
  });

  it("forwards the caller signal to the shop lookup during oauth2 credential validation", async () => {
    const controller = new AbortController();
    let calls = 0;
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        return Response.json({ user_id: 42, shop_id: 99 });
      }
      const signal = init?.signal;
      if (!signal) return Response.json({});
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        controller.abort();
      });
    });

    await expect(
      credentialValidators.oauth2!(oauthCredential, {
        fetcher: fetcher as typeof fetch,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ status: 504 });
  });

  it("forwards the caller signal during oauth code exchange", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(
      oauth.exchangeCode!({
        code: "auth_code",
        codeVerifier: "verifier",
        redirectUri: "https://example.com/callback",
        tokenUrl: "https://api.etsy.com/v3/public/oauth/token",
        clientConfig: {
          service: "etsy",
          clientId: "etsy_client_id",
          clientSecret: "etsy_client_secret",
          extra: {},
          secretExtra: { sharedSecret: "etsy_shared_secret" },
        },
        fetcher: fetcher as typeof fetch,
        signal: controller.signal,
        createError: (message) => new Error(message),
      }),
    ).rejects.toMatchObject({ status: 504 });
  });
});
