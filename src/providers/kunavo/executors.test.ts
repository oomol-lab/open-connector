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

it("validates a capped key with one read-only balance GET and keeps only the key identity", async () => {
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe("https://api.kunavo.com/v1/balance");
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("manual");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer example-key");
    return Response.json({
      balance_usd: 21.3,
      api_key: { id: "key-123", name: "Daily reports", prefix: "private", monthly_limit: { remaining_usd: 0 } },
      auto_recharge: { enabled: true },
    });
  });
  await expect(credentialValidators.apiKey!({ apiKey: "example-key", values: {} }, { fetcher })).resolves.toEqual({
    profile: { accountId: "key-123", displayName: "Daily reports" },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("rejects a balance response without a key ID without passing the payload to the caller", async () => {
  const fetcher = async () => Response.json({ balance_usd: 12, api_key: { name: "private" } });
  await expect(credentialValidators.apiKey!({ apiKey: "example-key", values: {} }, { fetcher })).rejects.toMatchObject({
    status: 502,
    details: undefined,
  });
});

it.each([
  [401, "authentication_error", "Check your Kunavo API key."],
  [403, "permission_error", "Check the IP allowlist for your Kunavo API key."],
] as const)("maps HTTP %i differently during setup and execution", async (status, type, message) => {
  const fetcher = async () => Response.json({ error: { type, message: "Private account detail" } }, { status });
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

it.each([307, 308])("never replays chat input to a redirect target on HTTP %i", async (status) => {
  const fetcher = vi.fn(async () => new Response(null, { status, headers: { location: "https://other.example/" } }));
  vi.stubGlobal("fetch", fetcher);
  await expect(executors["kunavo.create_chat_completion"]!(chat, context)).resolves.toMatchObject({
    ok: false,
    error: { code: "provider_error", details: { status } },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each([
  { code: "model_not_found", type: "invalid_request_error" },
  { code: null, type: "model_not_found" },
  { code: "not_found_error", type: "not_found_error", param: null },
])("suggests discovery for an unknown model without echoing the request or changing models", async (error) => {
  const fetcher = vi.fn(async () => Response.json({ error: { ...error, message: "Private input" } }, { status: 404 }));
  vi.stubGlobal("fetch", fetcher);
  const result = await executors["kunavo.create_chat_completion"]!({ ...chat, model: "sonnet" }, context);
  expect(result).toMatchObject({
    ok: false,
    error: {
      code: "invalid_input",
      message: expect.stringContaining("kunavo.list_chat_models"),
      details: { status: 404 },
    },
  });
  expect(JSON.stringify(result)).not.toContain("Private input");
  expect(fetcher).toHaveBeenCalledOnce();
});

it("does not suggest model discovery for non-chat 404 responses", async () => {
  const fetcher = vi.fn(async () => Response.json({ error: { code: "not_found_error" } }, { status: 404 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(executors["kunavo.list_chat_models"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: { message: "Kunavo API returned HTTP 404" },
  });
  await expect(credentialValidators.apiKey!({ apiKey: "example-key", values: {} }, { fetcher })).rejects.toMatchObject({
    status: 404,
    message: "Kunavo API returned HTTP 404",
  });
});

it("prefers a specific 404 code to a conflicting error type", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ error: { code: "other_error", type: "model_not_found" } }, { status: 404 }),
  );
  await expect(executors["kunavo.create_chat_completion"]!(chat, context)).resolves.toMatchObject({
    ok: false,
    error: { code: "invalid_input", message: "Kunavo API returned HTTP 404", details: { status: 404 } },
  });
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
  [429, "rate_limited"],
  [503, "provider_error"],
] as const)("returns the retry delay for HTTP %i without retrying or including upstream text", async (status, code) => {
  const fetcher = vi.fn(async () =>
    Response.json({ error: { message: "Private input" } }, { status, headers: { "Retry-After": "45" } }),
  );
  vi.stubGlobal("fetch", fetcher);
  const result = await executors["kunavo.create_chat_completion"]!(chat, context);
  expect(result).toMatchObject({
    ok: false,
    error: { code, details: { status, details: { retryAfterSeconds: 45 } } },
  });
  expect(JSON.stringify(result)).not.toContain("Private input");
  expect(fetcher).toHaveBeenCalledOnce();
});

it("rejects malformed successful completions without exposing the body", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ id: "answer", choices: { message: "Private input" } }));
  const result = await executors["kunavo.create_chat_completion"]!(chat, context);
  expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
  expect(JSON.stringify(result)).not.toContain("Private input");
});
