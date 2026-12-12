import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "atlara", displayName: "Atlara", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const invalidKeyResponse = {
  error: { code: "invalid_api_key", message: "This API key was not recognized." },
};

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("Atlara", () => {
  it("validates the API key with a model-list request", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.atlara.ai/v1/models");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      return Response.json({ object: "list", data: [{ id: "DeepSeek-V4.1-Flash" }] });
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      metadata: { validationEndpoint: "/models" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports a rejected API key as a connection field error with the Atlara message", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "invalid-key", values: {} },
        { fetcher: async () => Response.json(invalidKeyResponse, { status: 401 }) },
      ),
    ).rejects.toMatchObject({ status: 400, message: "This API key was not recognized." });
  });

  it("asks the caller to reconnect when a stored key is rejected during execution", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal("fetch", async () => Response.json(invalidKeyResponse, { status: 401 }));

    await expect(executors["atlara.list_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "This API key was not recognized." },
    });
  });

  it("requires its own API key and never borrows another provider's credential", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    const fetcher = vi.fn(async () => Response.json({ object: "list", data: [] }));
    vi.stubGlobal("fetch", fetcher);
    const getCredential = vi.fn(async (service: string) =>
      service === "openai" ? { ...credential, apiKey: "openai-key" } : undefined,
    );

    await expect(executors["atlara.list_models"]!({}, { getCredential })).resolves.toMatchObject({
      ok: false,
      error: { message: "Configure atlara API key credentials first." },
    });
    expect(getCredential).toHaveBeenCalledWith("atlara");
    expect(getCredential).not.toHaveBeenCalledWith("openai");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends chat completions as non-streaming requests and rejects stream=true locally", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    const model = "DeepSeek-V4.1-Flash";
    const messages = [{ role: "user", content: "Hello" }];
    const output = { id: "reply", choices: [{ message: { role: "assistant", content: "Hello" } }] };
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.atlara.ai/v1/chat/completions");
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      expect(JSON.parse(String(init?.body))).toEqual({ model, messages, max_tokens: 16, stream: false });
      return Response.json(output);
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["atlara.create_chat_completion"]!({ model, messages, max_tokens: 16 }, context),
    ).resolves.toEqual({ ok: true, output });
    await expect(
      executors["atlara.create_chat_completion"]!({ model, messages, stream: true }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

it.each([401, 403])("preserves ambiguous HTTP %i as a provider error in validation and execution", async (status) => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  const fetcher = async () =>
    Response.json({ error: { code: "model_restricted", message: "Model unavailable" } }, { status });
  vi.stubGlobal("fetch", fetcher);
  await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject({
    status,
    code: "provider_error",
  });
  await expect(executors["atlara.list_models"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: { code: "provider_error", message: "Model unavailable" },
  });
});

it.each([400, 404, 422, 429, 502])("preserves the shared classification for upstream HTTP %i", async (status) => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  vi.stubGlobal("fetch", async () => Response.json({ error: { message: "Upstream error" } }, { status }));
  await expect(executors["atlara.list_models"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: {
      code: status === 429 ? "rate_limited" : status >= 500 ? "provider_error" : "invalid_input",
      message: "Upstream error",
    },
  });
});
