import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "airub", displayName: "airub", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const invalidKeyResponse = {
  error: { message: "Invalid API key.", type: "invalid_api_key", code: 401 },
};

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("airub", () => {
  it("reports a rejected API key as a connection field error with the airub message", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "invalid-key", values: {} },
        { fetcher: async () => Response.json(invalidKeyResponse, { status: 401 }) },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Invalid API key." });
  });

  it("asks the caller to reconnect when a stored key is rejected during execution", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal("fetch", async () => Response.json(invalidKeyResponse, { status: 401 }));

    await expect(executors["airub.list_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Invalid API key." },
    });
  });

  it("requires its own API key and never borrows another provider's credential", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    const fetcher = vi.fn(async () => Response.json({ object: "list", data: [] }));
    vi.stubGlobal("fetch", fetcher);
    const getCredential = vi.fn(async (service: string) =>
      service === "openai" ? { ...credential, apiKey: "openai-key" } : undefined,
    );

    await expect(executors["airub.list_models"]!({}, { getCredential })).resolves.toMatchObject({
      ok: false,
      error: { message: "Configure airub API key credentials first." },
    });
    expect(getCredential).toHaveBeenCalledWith("airub");
    expect(getCredential).not.toHaveBeenCalledWith("openai");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

it.each([401, 403])("preserves ambiguous HTTP %i as a provider error in validation and execution", async (status) => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  const fetcher = async () =>
    Response.json({ error: { message: "Model unavailable", type: "permission_denied", code: status } }, { status });
  vi.stubGlobal("fetch", fetcher);
  await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject({
    status,
    code: "provider_error",
  });
  await expect(executors["airub.list_models"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: { code: "provider_error", message: "Model unavailable" },
  });
});

it.each([400, 404, 422, 429, 502])("preserves the shared classification for HTTP %i", async (status) => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  vi.stubGlobal("fetch", async () => Response.json({ error: { message: "Request error" } }, { status }));
  await expect(executors["airub.list_models"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: {
      code: status === 429 ? "rate_limited" : status >= 500 ? "provider_error" : "invalid_input",
      message: "Request error",
    },
  });
});
