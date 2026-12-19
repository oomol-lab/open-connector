import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "hopscotch", displayName: "Hopscotch", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const chatInput = { model: "z-ai/glm-5.3", messages: [{ role: "user", content: "Hello" }] };
const errorResponse = (status: number, message: string) =>
  Response.json({ error: { message, type: "api_error", code: "" } }, { status });

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("hopscotch", () => {
  it("validates the API key with a model-list request", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.hopscotchlabs.ai/v1/models");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      return Response.json({ object: "list", data: [{ id: "z-ai/glm-5.3" }] });
    });

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      metadata: { validationEndpoint: "/models" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports a rejected API key as a connection field error with the Hopscotch message", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "invalid-key", values: {} },
        { fetcher: async () => errorResponse(401, "Invalid API key") },
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_input", message: "Invalid API key" });
  });

  it.each([
    ["hopscotch.list_models", {}],
    ["hopscotch.create_chat_completion", chatInput],
  ] as const)("asks the caller to reconnect when %s rejects a stored key", async (action, input) => {
    vi.stubGlobal("fetch", async () => errorResponse(401, "Invalid API key"));

    await expect(executors[action]!(input, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Invalid API key" },
    });
  });

  it("keeps a chat completion HTTP 403 as a provider error", async () => {
    vi.stubGlobal("fetch", async () => errorResponse(403, "Model unavailable"));

    await expect(executors["hopscotch.create_chat_completion"]!(chatInput, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "Model unavailable" },
    });
  });

  it.each([
    [400, "invalid_input"],
    [429, "rate_limited"],
    [502, "provider_error"],
  ])("preserves the shared classification for HTTP %i", async (status, code) => {
    vi.stubGlobal("fetch", async () => errorResponse(status, "Request error"));

    await expect(executors["hopscotch.create_chat_completion"]!(chatInput, context)).resolves.toMatchObject({
      ok: false,
      error: { code, message: "Request error" },
    });
  });

  it("passes on Retry-After from a rate-limited response", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: { message: "Too many requests", type: "api_error", code: "" } },
        { status: 429, headers: { "retry-after": "5" } },
      ),
    );

    await expect(executors["hopscotch.create_chat_completion"]!(chatInput, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 5 } } },
    });
  });

  it("does not replay chat input to another origin on a redirect", async () => {
    const fetcher = vi.fn(
      async (_url: RequestInfo | URL) =>
        new Response(null, { status: 307, headers: { location: "https://example.com/v1/chat/completions" } }),
    );
    vi.stubGlobal("fetch", fetcher);

    await expect(executors["hopscotch.create_chat_completion"]!(chatInput, context)).resolves.toMatchObject({
      ok: false,
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0]![0])).toBe("https://api.hopscotchlabs.ai/v1/chat/completions");
  });

  it("sends chat completions as non-streaming requests and rejects stream=true locally", async () => {
    const output = { id: "reply", choices: [{ message: { role: "assistant", content: "Hello" } }] };
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.hopscotchlabs.ai/v1/chat/completions");
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      expect(JSON.parse(String(init?.body))).toEqual({ ...chatInput, max_tokens: 16, stream: false });
      return Response.json(output);
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["hopscotch.create_chat_completion"]!({ ...chatInput, max_tokens: 16 }, context),
    ).resolves.toEqual({ ok: true, output });
    await expect(
      executors["hopscotch.create_chat_completion"]!({ ...chatInput, stream: true }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("rejects malformed HTTP 200 model list and completion payloads", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-key", values: {} },
        { fetcher: async () => Response.json({ object: "list", data: [null] }) },
      ),
    ).rejects.toMatchObject({ status: 502 });

    vi.stubGlobal("fetch", async () => Response.json({ error: {} }));
    await expect(executors["hopscotch.create_chat_completion"]!(chatInput, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });
});
