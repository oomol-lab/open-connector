import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "impact_relay", displayName: "Impact Relay", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const invalidKeyResponse = {
  error: { code: "invalid_api_key", message: "Present a live Impact API key.", type: "authentication_error" },
};

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("Impact Relay", () => {
  it("validates the API key with a model-list request", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.impact-relay.com/v1/models");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      return Response.json({ object: "list", data: [{ id: "auto" }] });
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      metadata: { validationEndpoint: "/models" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports a rejected API key as a connection field error with the upstream message", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "invalid-key", values: {} },
        { fetcher: async () => Response.json(invalidKeyResponse, { status: 401 }) },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Present a live Impact API key." });
  });

  it("asks the caller to reconnect when a stored key is rejected during execution", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal("fetch", async () => Response.json(invalidKeyResponse, { status: 401 }));

    await expect(executors["impact_relay.list_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Present a live Impact API key." },
    });
  });

  it("sends chat completions as non-streaming requests and rejects stream=true locally", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    const messages = [{ role: "user", content: "Hello" }];
    const output = { id: "reply", choices: [{ message: { role: "assistant", content: "Hello" } }] };
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.impact-relay.com/v1/chat/completions");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ model: "auto", messages, max_tokens: 16, stream: false });
      return Response.json(output);
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["impact_relay.create_chat_completion"]!({ model: "auto", messages, max_tokens: 16 }, context),
    ).resolves.toEqual({ ok: true, output });
    await expect(
      executors["impact_relay.create_chat_completion"]!({ model: "auto", messages, stream: true }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
