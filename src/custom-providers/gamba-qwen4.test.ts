import type { ExecutionContext, ResolvedCredential } from "../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { gambaQwen4, normalizeGambaQwen4BaseUrl } from "./gamba-qwen4.ts";

function createGambaContext(
  options: {
    apiKey?: string;
    baseUrl?: string;
    defaultModel?: string;
    metadata?: Record<string, unknown>;
  } = {},
): ExecutionContext {
  const apiKey = options.apiKey ?? "qwen-secret";
  const values: Record<string, string> = {
    apiKey,
    ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
    ...(options.defaultModel !== undefined ? { defaultModel: options.defaultModel } : {}),
  };
  const credential: ResolvedCredential = {
    authType: "api_key",
    apiKey,
    values,
    metadata: options.metadata ?? {},
    profile: { accountId: "gamba_qwen4:llm.example.com", displayName: "Gamba Qwen4", grantedScopes: [] },
  };
  return {
    getCredential: async (service) => (service === "gamba_qwen4" ? credential : undefined),
  };
}

describe("gamba_qwen4 custom provider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("normalizes base URLs with or without /v1 and rejects unsafe targets", () => {
    expect(normalizeGambaQwen4BaseUrl("https://llm.example.com")).toBe("https://llm.example.com/v1");
    expect(normalizeGambaQwen4BaseUrl("https://llm.example.com/v1/")).toBe("https://llm.example.com/v1");
    expect(normalizeGambaQwen4BaseUrl("https://llm.example.com/gateway")).toBe("https://llm.example.com/gateway/v1");
    expect(() => normalizeGambaQwen4BaseUrl("https://user:pass@llm.example.com")).toThrow(
      "baseUrl must not include credentials",
    );
    expect(() => normalizeGambaQwen4BaseUrl("http://127.0.0.1:8000", false)).toThrow();
  });

  it("validates credentials against /v1/models and auto-selects first model when defaultModel is blank", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        object: "list",
        data: [
          { id: "qwen4-local-model", object: "model" },
          { id: "qwen4-embed", object: "model" },
        ],
      }),
    );
    const mod = await gambaQwen4.load();
    const result = await mod.credentialValidators!.apiKey!(
      {
        apiKey: "gamba-key",
        values: { apiKey: "gamba-key", baseUrl: "https://llm.example.com" },
      },
      { fetcher },
    );

    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://llm.example.com/v1/models");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer gamba-key");
    expect(result).toEqual({
      profile: {
        accountId: "gamba_qwen4:llm.example.com",
        displayName: "Gamba Qwen4 (llm.example.com)",
      },
      metadata: {
        apiBaseUrl: "https://llm.example.com/v1",
        defaultModel: "qwen4-local-model",
        validationEndpoint: "/models",
        availableModels: ["qwen4-local-model", "qwen4-embed"],
      },
    });
  });

  it("executes list_models, chat_completions, and responses using the connection defaultModel", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ object: "list", data: [{ id: "qwen4-local" }] }))
      .mockResolvedValueOnce(
        Response.json({
          id: "chatcmpl-1",
          choices: [{ message: { role: "assistant", content: "Hello" } }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "resp-1",
          output: [{ type: "message", content: [{ type: "output_text", text: "Done" }] }],
        }),
      );
    vi.stubGlobal("fetch", fetcher);

    const mod = await gambaQwen4.load();
    const ctx = createGambaContext({
      baseUrl: "https://llm.example.com",
      metadata: { apiBaseUrl: "https://llm.example.com/v1", defaultModel: "qwen4-local" },
    });

    const models = await mod.executors["gamba_qwen4.list_models"]!({}, ctx);
    expect(models).toEqual({ ok: true, output: { object: "list", data: [{ id: "qwen4-local" }] } });

    const chat = await mod.executors["gamba_qwen4.chat_completions"]!(
      { messages: [{ role: "user", content: "Hi" }], temperature: 0.2 },
      ctx,
    );
    expect(chat.ok).toBe(true);
    expect(String(fetcher.mock.calls[1]![0])).toBe("https://llm.example.com/v1/chat/completions");
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body))).toEqual({
      model: "qwen4-local",
      messages: [{ role: "user", content: "Hi" }],
      temperature: 0.2,
    });

    const resp = await mod.executors["gamba_qwen4.responses"]!({ input: "Summarize" }, ctx);
    expect(resp.ok).toBe(true);
    expect(String(fetcher.mock.calls[2]![0])).toBe("https://llm.example.com/v1/responses");
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]?.body))).toEqual({
      model: "qwen4-local",
      input: "Summarize",
    });
  });

  it("rejects stream=true and missing model when no defaultModel is configured", async () => {
    const mod = await gambaQwen4.load();
    const ctxNoDefault = createGambaContext({ baseUrl: "https://llm.example.com/v1" });

    const streaming = await mod.executors["gamba_qwen4.chat_completions"]!(
      { model: "qwen4-local", messages: [{ role: "user", content: "Hi" }], stream: true },
      ctxNoDefault,
    );
    expect(streaming).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: "stream=true is not supported by connector actions",
      },
    });

    const missingModel = await mod.executors["gamba_qwen4.chat_completions"]!(
      { messages: [{ role: "user", content: "Hi" }] },
      ctxNoDefault,
    );
    expect(missingModel).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: "model is required when no defaultModel is configured on the connection.",
      },
    });
  });

  it("maps upstream errors and proxies arbitrary OpenAI-compatible paths", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: { message: "Invalid bearer token", type: "authentication_error" } }, { status: 401 }),
      )
      .mockResolvedValueOnce(Response.json({ data: [{ embedding: [0.1, 0.2] }] }));
    vi.stubGlobal("fetch", fetcher);

    const mod = await gambaQwen4.load();
    const ctx = createGambaContext({
      apiKey: "tok-123",
      baseUrl: "https://llm.example.com",
      defaultModel: "qwen4-local",
    });

    const unauth = await mod.executors["gamba_qwen4.list_models"]!({}, ctx);
    expect(unauth).toMatchObject({
      ok: false,
      error: {
        code: "authorization_failed",
        message: "Invalid bearer token",
      },
    });

    const proxied = await mod.proxy!(
      { method: "POST", endpoint: "/embeddings", body: { model: "qwen4-embed", input: "hello" } },
      ctx,
    );
    expect(proxied).toMatchObject({
      ok: true,
      response: {
        status: 200,
        data: { data: [{ embedding: [0.1, 0.2] }] },
      },
    });
    const [proxyUrl, proxyInit] = fetcher.mock.calls[1]!;
    expect(String(proxyUrl)).toBe("https://llm.example.com/v1/embeddings");
    expect(new Headers(proxyInit?.headers).get("authorization")).toBe("Bearer tok-123");
  });
});
