import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { validateActionInput } from "../../core/validation.ts";
import { buildExampleInput } from "../../server/api/action-example.ts";
import { bf16Actions } from "./actions.ts";
import { credentialValidators, executors, proxy } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "sk-bf16-v1-test-key",
  values: {},
  profile: { accountId: "bf16", displayName: "bf16.ai", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const invalidKeyResponse = {
  error: {
    message: "Invalid bf16 API key",
    type: "authentication_error",
    param: null,
    code: "invalid_api_key",
  },
};
const createChatCompletionAction = bf16Actions.find((action) => action.name === "create_chat_completion")!;
const listModelsAction = bf16Actions.find((action) => action.name === "list_models")!;

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("bf16.ai", () => {
  it("classifies list_models as read and paid chat completions as write", () => {
    expect(listModelsAction.operationType).toBe("read");
    expect(createChatCompletionAction.operationType).toBe("write");
  });

  it("generates a usable chat example and validates message roles", () => {
    const example = buildExampleInput(createChatCompletionAction.inputSchema);
    expect(example.messages).toEqual([{ role: "user", content: expect.stringMatching(/\S/) }]);
    expect(validateActionInput(createChatCompletionAction, example).valid).toBe(true);

    expect(
      validateActionInput(createChatCompletionAction, {
        model: "bf16/auto",
        messages: [{}],
      }).valid,
    ).toBe(false);
    expect(
      validateActionInput(createChatCompletionAction, {
        model: "bf16/auto",
        messages: [{ role: "user" }],
      }).valid,
    ).toBe(false);
    expect(
      validateActionInput(createChatCompletionAction, {
        model: "bf16/auto",
        messages: [
          { role: "system", content: "Be concise." },
          { role: "user", content: [{ type: "text", text: "What time is it?" }] },
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "call_1", type: "function", function: { name: "clock", arguments: "{}" } }],
          },
          { role: "tool", tool_call_id: "call_1", content: "12:00Z" },
        ],
      }).valid,
    ).toBe(true);
    expect(
      validateActionInput(createChatCompletionAction, {
        model: "bf16/auto",
        messages: [
          {
            role: "assistant",
            tool_calls: [{ id: "call_1", type: "function", function: { name: "clock", arguments: "{}" } }],
          },
        ],
      }).valid,
    ).toBe(true);
  });

  it("validates API keys via /models without running inference and trims surrounding whitespace", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.bf16.ai/v1/models");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-bf16-v1-test-key");
      return Response.json({ object: "list", data: [{ id: "bf16/auto" }] });
    });

    await expect(
      credentialValidators.apiKey!({ apiKey: "  sk-bf16-v1-test-key  ", values: {} }, { fetcher }),
    ).resolves.toEqual({
      metadata: { validationEndpoint: "/models" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("rejects empty or whitespace API keys locally during validation and execution", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    const fetcher = vi.fn(async () => Response.json({ object: "list", data: [] }));
    vi.stubGlobal("fetch", fetcher);

    await expect(credentialValidators.apiKey!({ apiKey: "   ", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 400,
      message: "bf16.ai API key is required.",
    });
    await expect(
      executors["bf16.list_models"]!({}, { getCredential: async () => ({ ...credential, apiKey: "   " }) }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Configure bf16 API key credentials first." },
    });
    await expect(
      proxy({ method: "GET", endpoint: "/models" }, { getCredential: async () => ({ ...credential, apiKey: "" }) }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Configure bf16 API key credentials first." },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reports a rejected API key as a connection field error with the bf16.ai message", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "sk-bf16-v1-invalid", values: {} },
        { fetcher: async () => Response.json(invalidKeyResponse, { status: 401 }) },
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_input", message: "Invalid bf16 API key" });
  });

  it("asks the caller to reconnect when a stored key is rejected during execution", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal("fetch", async () => Response.json(invalidKeyResponse, { status: 401 }));

    await expect(executors["bf16.list_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Invalid bf16 API key" },
    });
  });

  it("requires its own API key and never borrows another provider's credential", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    const fetcher = vi.fn(async () => Response.json({ object: "list", data: [] }));
    vi.stubGlobal("fetch", fetcher);
    const getCredential = vi.fn(async (service: string) =>
      service === "openai" ? { ...credential, apiKey: "openai-key" } : undefined,
    );

    await expect(executors["bf16.list_models"]!({}, { getCredential })).resolves.toMatchObject({
      ok: false,
      error: { message: "Configure bf16 API key credentials first." },
    });
    expect(getCredential).toHaveBeenCalledWith("bf16");
    expect(getCredential).not.toHaveBeenCalledWith("openai");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends chat completions as non-streaming requests and rejects stream=true locally", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    const model = "bf16/auto";
    const messages = [{ role: "user", content: "Hello" }];
    const output = {
      id: "chatcmpl_test",
      model,
      choices: [{ message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }],
    };
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.bf16.ai/v1/chat/completions");
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-bf16-v1-test-key");
      expect(JSON.parse(String(init?.body))).toEqual({ model, messages, max_tokens: 16, stream: false });
      return Response.json(output);
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["bf16.create_chat_completion"]!({ model, messages, max_tokens: 16 }, context),
    ).resolves.toEqual({ ok: true, output });
    await expect(
      executors["bf16.create_chat_completion"]!({ model, messages, stream: true }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports malformed model list responses as provider errors", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal("fetch", async () => Response.json({ object: "list", data: "not-an-array" }));

    await expect(executors["bf16.list_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "bf16.ai model list data returned a non-array payload" },
    });
  });

  it("preserves Retry-After on HTTP 429 responses for both actions and proxy", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: { message: "Rate limit exceeded", type: "rate_limit_error" } },
        { status: 429, headers: { "Retry-After": "12" } },
      ),
    );

    await expect(executors["bf16.list_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "rate_limited",
        message: "Rate limit exceeded",
        details: { status: 429, details: { retryAfterSeconds: 12 } },
      },
    });
    await expect(proxy({ method: "GET", endpoint: "/models" }, context)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "rate_limited",
        message: "Rate limit exceeded",
        details: { status: 429, details: { retryAfterSeconds: 12 } },
      },
    });
  });

  it("forwards proxy requests to api.bf16.ai/v1 with Bearer auth and surfaces invalid-key errors", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.bf16.ai/v1/models");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-bf16-v1-test-key");
      return Response.json({ object: "list", data: [{ id: "deepseek/deepseek-v4.1-flash-uncensored" }] });
    });

    await expect(proxy({ method: "GET", endpoint: "/models" }, context)).resolves.toMatchObject({
      ok: true,
      response: {
        status: 200,
        data: { object: "list", data: [{ id: "deepseek/deepseek-v4.1-flash-uncensored" }] },
      },
    });

    vi.stubGlobal("fetch", async () => Response.json(invalidKeyResponse, { status: 401 }));
    await expect(proxy({ method: "GET", endpoint: "/models" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Invalid bf16 API key" },
    });
  });

  it.each([401, 403])("preserves ambiguous HTTP %i as a provider error in validation and execution", async (status) => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    const fetcher = async () =>
      Response.json(
        { error: { type: "authentication_error", code: "model_restricted", message: "Model unavailable" } },
        { status },
      );
    vi.stubGlobal("fetch", fetcher);

    await expect(
      credentialValidators.apiKey!({ apiKey: "sk-bf16-v1-test-key", values: {} }, { fetcher }),
    ).rejects.toMatchObject({
      status,
      code: "provider_error",
    });
    await expect(executors["bf16.list_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "Model unavailable" },
    });
  });

  it.each([400, 402, 404, 422, 429, 502])(
    "preserves the shared classification for upstream HTTP %i",
    async (status) => {
      setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
      vi.stubGlobal("fetch", async () => Response.json({ error: { message: "Upstream error" } }, { status }));

      await expect(executors["bf16.list_models"]!({}, context)).resolves.toMatchObject({
        ok: false,
        error: {
          code:
            status === 402
              ? "insufficient_credit"
              : status === 429
                ? "rate_limited"
                : status >= 500
                  ? "provider_error"
                  : "invalid_input",
          message: "Upstream error",
        },
      });
    },
  );

  it("handles non-JSON upstream error responses cleanly", async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal("fetch", async () => new Response("Bad Gateway", { status: 502 }));

    await expect(executors["bf16.list_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "Bad Gateway" },
    });
  });
});
