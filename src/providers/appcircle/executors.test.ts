import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors, proxy } from "./executors.ts";

const tokenUrl = "https://auth.appcircle.io/auth/v1/api-key/token";
const values = { apiKeyName: "ci-key" };

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "appcircle-test-key",
      values,
      profile: { accountId: "appcircle:test", displayName: "Appcircle test", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
}

/** Answer the token exchange, then abort the caller while the API request is in flight. */
function abortDuringApiRequest(controller: AbortController) {
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    if (String(url) === tokenUrl) {
      return Response.json({ access_token: "token" });
    }
    controller.abort();
    init?.signal?.throwIfAborted();
    return Response.json({ data: [], profiles: [] });
  });
}

/** Abort the caller while the token exchange is in flight. */
function abortDuringTokenExchange(controller: AbortController) {
  return vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    controller.abort();
    init?.signal?.throwIfAborted();
    return Response.json({ access_token: "token", data: [] });
  });
}

const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "Appcircle request timed out", details: { status: 504 } },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("appcircle request cancellation and transport errors", () => {
  it.each([
    "list_organizations",
    "list_build_profiles",
    "list_distribution_profiles",
    "list_enterprise_store_profiles",
  ])("aborts the in-flight API request of %s", async (action) => {
    const controller = new AbortController();
    const fetcher = abortDuringApiRequest(controller);
    vi.stubGlobal("fetch", fetcher);

    const result = await executors[`appcircle.${action}`]!({}, createContext(controller.signal));

    expect(result).toMatchObject(timedOut);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("aborts the token exchange before calling the API", async () => {
    const controller = new AbortController();
    const fetcher = abortDuringTokenExchange(controller);
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["appcircle.list_organizations"]!({}, createContext(controller.signal));

    expect(result).toMatchObject(timedOut);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("aborts the proxy token exchange before sending the proxied request", async () => {
    const controller = new AbortController();
    const fetcher = abortDuringTokenExchange(controller);
    vi.stubGlobal("fetch", fetcher);

    const result = await proxy(
      { endpoint: "/identity/v1/organizations", method: "GET" },
      createContext(controller.signal),
    );

    expect(result).toMatchObject({ ok: false, error: { message: "Appcircle request timed out" } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["token exchange", abortDuringTokenExchange],
    ["organization lookup", abortDuringApiRequest],
  ])("aborts credential validation during the %s", async (_name, createFetcher) => {
    const controller = new AbortController();

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "appcircle-test-key", values },
        { fetcher: createFetcher(controller), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504, message: "Appcircle request timed out" });
  });

  it("maps network failures during credential validation to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(
      credentialValidators.apiKey!({ apiKey: "appcircle-test-key", values }, { fetcher }),
    ).rejects.toMatchObject({ status: 502, message: "Appcircle request failed: fetch failed" });
  });

  it("keeps the status and message of upstream HTTP errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ message: "slow down" }, { status: 429 })),
    );

    const result = await executors["appcircle.list_organizations"]!({}, createContext());

    expect(result).toMatchObject({ ok: false, error: { message: "slow down", details: { status: 429 } } });
  });

  it.each([401, 403])("preserves HTTP %i during token exchange and organization lookup", async (status) => {
    const denied = () => Response.json({ message: "denied" }, { status });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(denied())
      .mockResolvedValueOnce(Response.json({ access_token: "token" }))
      .mockResolvedValueOnce(denied());
    vi.stubGlobal("fetch", fetcher);
    const expected = { ok: false, error: { code: "provider_error", message: "denied", details: { status } } };
    expect(await executors["appcircle.list_organizations"]!({}, createContext())).toMatchObject(expected);
    expect(await executors["appcircle.list_organizations"]!({}, createContext())).toMatchObject(expected);
    expect(new URL(String(fetcher.mock.calls[2]![0])).pathname).toBe("/identity/v1/organizations");
  });
});
