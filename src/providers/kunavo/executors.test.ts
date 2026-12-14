import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const credential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "example-key",
  profile: { accountId: "sample", displayName: "Sample", grantedScopes: [] },
  values: {},
  metadata: {},
};
const context: ExecutionContext = { getCredential: async (service) => (service === "kunavo" ? credential : undefined) };
const chat = { model: "claude-sonnet-5-5", messages: [{ role: "user", content: "Hello" }], max_tokens: 32 };

afterEach(() => {
  vi.unstubAllGlobals();
});

it("checks the key with a single catalog GET and no inference", async () => {
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe("https://api.kunavo.com/v1/models");
    expect(init?.method).toBe("GET");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer example-key");
    return Response.json({ object: "list", data: [] });
  });
  await expect(credentialValidators.apiKey!({ apiKey: "example-key", values: {} }, { fetcher })).resolves.toMatchObject(
    {
      metadata: { validationEndpoint: "/models" },
    },
  );
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each([
  [401, "authentication_error", "Key rejected"],
  [403, "permission_error", "IP address not allowed"],
] as const)("maps HTTP %i differently during setup and execution", async (status, type, message) => {
  const fetcher = async () => Response.json({ error: { type, message } }, { status });
  await expect(credentialValidators.apiKey!({ apiKey: "example-key", values: {} }, { fetcher })).rejects.toMatchObject({
    status: 400,
    message,
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(executors["kunavo.list_chat_models"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: { code: "authorization_failed", message },
  });
});

it("does not use an OpenAI credential for a Kunavo request", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const getCredential = vi.fn(async (service: string) => (service === "openai" ? credential : undefined));
  await expect(executors["kunavo.create_chat_completion"]!(chat, { getCredential })).resolves.toMatchObject({
    ok: false,
    error: { code: "authorization_failed" },
  });
  expect(getCredential).toHaveBeenCalledExactlyOnceWith("kunavo");
  expect(fetcher).not.toHaveBeenCalled();
});

it("selects chat models by endpoint and preserves full IDs, limits and capabilities", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      object: "list",
      data: [
        { id: "image-model", kunavo: { endpoint: "image" } },
        {
          id: "chat-v2",
          context_length: 8192,
          kunavo: { endpoint: "chat", max_output_tokens: 2048, capabilities: ["tools"] },
        },
        { id: "unknown-endpoint" },
        { id: "new-model", kunavo: { endpoint: "chat", context_window: 16384 } },
      ],
    }),
  );
  await expect(executors["kunavo.list_chat_models"]!({}, context)).resolves.toEqual({
    ok: true,
    output: {
      data: [
        { id: "chat-v2", context_length: 8192, max_output_tokens: 2048, capabilities: ["tools"] },
        { id: "new-model", context_length: 16384, max_output_tokens: null },
      ],
    },
  });
});

it("rejects a malformed chat catalog entry rather than suggesting an unusable model ID", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ data: [{ kunavo: { endpoint: "chat" } }] }));
  await expect(executors["kunavo.list_chat_models"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: { code: "provider_error" },
  });
});

it("sends the chosen model and token cap once and rejects streaming before a second request", async () => {
  const reply = {
    id: "answer",
    model: chat.model,
    choices: [{ message: { role: "assistant", content: "Hi" } }],
    usage: { total_tokens: 12 },
  };
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe("https://api.kunavo.com/v1/chat/completions");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer example-key");
    expect(JSON.parse(String(init?.body))).toEqual({ ...chat, stream: false });
    return Response.json(reply);
  });
  vi.stubGlobal("fetch", fetcher);
  const complete = executors["kunavo.create_chat_completion"]!;
  await expect(complete(chat, context)).resolves.toEqual({ ok: true, output: reply });
  await expect(complete({ ...chat, stream: true }, context)).resolves.toMatchObject({
    ok: false,
    error: { code: "invalid_input" },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("directs callers to the catalog when a model name is unknown without silently switching models", async () => {
  const fetcher = vi.fn(async () =>
    Response.json(
      {
        error: { type: "model_not_found", message: "Unknown model sonnet." },
      },
      { status: 404 },
    ),
  );
  vi.stubGlobal("fetch", fetcher);
  const result = await executors["kunavo.create_chat_completion"]!({ ...chat, model: "sonnet" }, context);
  expect(result).toMatchObject({
    ok: false,
    error: {
      code: "invalid_input",
      message: expect.stringMatching(/Unknown model sonnet.*kunavo\.list_chat_models/),
      details: { status: 404 },
    },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("reports insufficient credit without returning private wallet details or billing links", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json(
      {
        error: {
          type: "insufficient_quota",
          message: "Balance is 1.23",
          balance_usd: 1.23,
          topup_url: "https://example.com/billing",
        },
      },
      { status: 402 },
    ),
  );
  const result = await executors["kunavo.create_chat_completion"]!(chat, context);
  expect(result).toMatchObject({ ok: false, error: { code: "insufficient_credit", details: { status: 402 } } });
  expect(JSON.stringify(result)).not.toMatch(/1\.23|example\.com/);
});

it.each([
  [404, "invalid_input"],
  [429, "rate_limited"],
  [503, "provider_error"],
] as const)(
  "preserves the nested error message and status for HTTP %i without retrying a completion",
  async (status, code) => {
    const fetcher = vi.fn(async () => Response.json({ error: { message: "Request failed" } }, { status }));
    vi.stubGlobal("fetch", fetcher);
    await expect(executors["kunavo.create_chat_completion"]!(chat, context)).resolves.toMatchObject({
      ok: false,
      error: { code, message: "Request failed", details: { status } },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  },
);
