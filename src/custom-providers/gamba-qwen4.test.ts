import type { ExecutionContext, ResolvedCredential } from "../core/types.ts";

import { Buffer } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../core/guarded-fetch.ts";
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
  beforeEach(() => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    setDefaultGuardedFetchDnsLookup(null);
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

  it.each(["wav", "mp3", "m4a", "ogg", "webm"])(
    "forwards multimodal chat_completions with text, image_url, and input_audio (%s)",
    async (format) => {
      const sampleAudioBase64 = Buffer.from(`fake-${format}-audio-bytes`).toString("base64");
      const fetcher = vi.fn<typeof fetch>(async () =>
        Response.json({
          id: `chatcmpl-audio-${format}`,
          choices: [{ message: { role: "assistant", content: "Lunch 68 dollars on HSBC" } }],
        }),
      );
      vi.stubGlobal("fetch", fetcher);

      const mod = await gambaQwen4.load();
      const ctx = createGambaContext({
        baseUrl: "https://llm.example.com",
        defaultModel: "qwen4-local",
      });

      const messages = [
        {
          role: "user",
          content: [
            { type: "text", text: "Extract the expense from this receipt image and voice memo." },
            { type: "image_url", image_url: { url: "https://cdn.example.com/receipt.jpg", detail: "low" } },
            { type: "input_audio", input_audio: { data: sampleAudioBase64, format } },
          ],
        },
      ];
      const result = await mod.executors["gamba_qwen4.chat_completions"]!({ messages, temperature: 0 }, ctx);

      expect(result).toEqual({
        ok: true,
        output: {
          id: `chatcmpl-audio-${format}`,
          choices: [{ message: { role: "assistant", content: "Lunch 68 dollars on HSBC" } }],
        },
      });
      const [url, init] = fetcher.mock.calls[0]!;
      expect(String(url)).toBe("https://llm.example.com/v1/chat/completions");
      expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
      expect(JSON.parse(String(init?.body))).toEqual({
        model: "qwen4-local",
        messages,
        temperature: 0,
      });
    },
  );

  it("rejects malformed input_audio parts in chat_completions before calling upstream", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);

    const mod = await gambaQwen4.load();
    const ctx = createGambaContext({
      baseUrl: "https://llm.example.com",
      defaultModel: "qwen4-local",
    });

    const badFormat = await mod.executors["gamba_qwen4.chat_completions"]!(
      {
        messages: [
          {
            role: "user",
            content: [{ type: "input_audio", input_audio: { data: "AAAA", format: "exe" } }],
          },
        ],
      },
      ctx,
    );
    expect(badFormat).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: "messages[].content[].input_audio.format must be one of: wav, mp3, m4a, ogg, webm",
      },
    });

    const emptyData = await mod.executors["gamba_qwen4.chat_completions"]!(
      {
        messages: [
          {
            role: "user",
            content: [{ type: "input_audio", input_audio: { data: "   ", format: "m4a" } }],
          },
        ],
      },
      ctx,
    );
    expect(emptyData).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { ext: "wav", mime: "audio/wav" },
    { ext: "mp3", mime: "audio/mpeg" },
    { ext: "m4a", mime: "audio/mp4" },
    { ext: "ogg", mime: "audio/ogg" },
    { ext: "webm", mime: "audio/webm" },
  ])("transcribes base64 audio (%s) via multipart /v1/audio/transcriptions", async ({ ext, mime }) => {
    const rawBytes = Buffer.from(`audio-payload-${ext}`);
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ text: "Lunch 68 dollars on HSBC" }));
    vi.stubGlobal("fetch", fetcher);

    const mod = await gambaQwen4.load();
    const ctx = createGambaContext({
      baseUrl: "https://llm.example.com",
      defaultModel: "qwen4-local",
    });

    const result = await mod.executors["gamba_qwen4.audio_transcriptions"]!(
      {
        file: { name: `memo.${ext}`, content_base64: rawBytes.toString("base64") },
        language: "en",
        prompt: "HSBC",
        temperature: 0,
      },
      ctx,
    );

    expect(result).toEqual({ ok: true, output: { text: "Lunch 68 dollars on HSBC" } });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://llm.example.com/v1/audio/transcriptions");
    expect(init?.method).toBe("POST");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer qwen-secret");
    expect(headers.has("content-type")).toBe(false);
    expect(init?.body).toBeInstanceOf(FormData);

    const formData = init?.body as FormData;
    expect(formData.get("model")).toBe("qwen4-local");
    expect(formData.get("language")).toBe("en");
    expect(formData.get("prompt")).toBe("HSBC");
    expect(formData.get("temperature")).toBe("0");
    const uploaded = formData.get("file");
    expect(uploaded).toBeInstanceOf(File);
    const uploadedFile = uploaded as File;
    expect(uploadedFile.name).toBe(`memo.${ext}`);
    expect(uploadedFile.type).toBe(mime);
    expect(Buffer.from(await uploadedFile.arrayBuffer())).toEqual(rawBytes);
  });

  it("normalizes plain-text transcription responses and downloads public file.url without leaking auth", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url, init) => {
        calls.push({ url: String(url), init });
        if (String(url) === "https://files.example.com/voice.m4a") {
          return new Response(Buffer.from("m4a-bytes"), {
            status: 200,
            headers: { "content-type": "audio/mp4" },
          });
        }
        return new Response("Lunch 68 dollars on HSBC", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }),
    );

    const mod = await gambaQwen4.load();
    const ctx = createGambaContext({
      baseUrl: "https://llm.example.com",
      defaultModel: "qwen4-local",
    });

    const result = await mod.executors["gamba_qwen4.audio_transcriptions"]!(
      {
        file: { name: "voice.m4a", url: "https://files.example.com/voice.m4a" },
        response_format: "text",
      },
      ctx,
    );

    expect(result).toEqual({ ok: true, output: { text: "Lunch 68 dollars on HSBC" } });
    expect(calls).toHaveLength(2);
    expect(new Headers(calls[0]!.init?.headers).has("authorization")).toBe(false);
    expect(calls[1]!.url).toBe("https://llm.example.com/v1/audio/transcriptions");
    const formData = calls[1]!.init?.body as FormData;
    const uploaded = formData.get("file") as File;
    expect(uploaded.name).toBe("voice.m4a");
    expect(uploaded.type).toBe("audio/mp4");
    expect(Buffer.from(await uploaded.arrayBuffer())).toEqual(Buffer.from("m4a-bytes"));
  });

  it("rejects private file.url even when private network access is enabled and rejects invalid transcription inputs", async () => {
    vi.stubEnv("OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK", "1");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);

    const mod = await gambaQwen4.load();
    const ctx = createGambaContext({
      baseUrl: "https://llm.example.com",
      defaultModel: "qwen4-local",
    });

    const privateUrl = await mod.executors["gamba_qwen4.audio_transcriptions"]!(
      { file: { name: "voice.wav", url: "http://10.0.0.5/voice.wav" } },
      ctx,
    );
    expect(privateUrl).toMatchObject({ ok: false, error: { code: "invalid_input" } });

    const loopbackUrl = await mod.executors["gamba_qwen4.audio_transcriptions"]!(
      { file: { name: "voice.wav", url: "http://127.0.0.1/voice.wav" } },
      ctx,
    );
    expect(loopbackUrl).toMatchObject({ ok: false, error: { code: "invalid_input" } });

    const bothSources = await mod.executors["gamba_qwen4.audio_transcriptions"]!(
      { file: { name: "voice.wav", url: "https://files.example.com/a.wav", content_base64: "AAAA" } },
      ctx,
    );
    expect(bothSources).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "provide only one of file.content_base64 or file.url" },
    });

    const badBase64 = await mod.executors["gamba_qwen4.audio_transcriptions"]!(
      { file: { name: "voice.wav", content_base64: "not valid base64!!!" } },
      ctx,
    );
    expect(badBase64).toMatchObject({ ok: false, error: { code: "invalid_input" } });

    expect(fetcher).not.toHaveBeenCalled();
  });

  it("proxies multimodal /chat/completions JSON and multipart /audio/transcriptions cleanly", async () => {
    const sampleAudio = Buffer.from("m4a-voice-note");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          id: "chatcmpl-proxy-audio",
          choices: [{ message: { role: "assistant", content: "Lunch 68 dollars on HSBC" } }],
        }),
      )
      .mockResolvedValueOnce(Response.json({ text: "Lunch 68 dollars on HSBC" }))
      .mockResolvedValueOnce(Response.json({ text: "Raw multipart ok" }));
    vi.stubGlobal("fetch", fetcher);

    const mod = await gambaQwen4.load();
    const ctx = createGambaContext({
      apiKey: "tok-audio",
      baseUrl: "https://llm.example.com",
      defaultModel: "qwen4-local",
    });

    const chatBody = {
      model: "qwen4-local",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Transcribe verbatim." },
            { type: "input_audio", input_audio: { data: sampleAudio.toString("base64"), format: "m4a" } },
          ],
        },
      ],
    };
    const chatRes = await mod.proxy!({ method: "POST", endpoint: "/chat/completions", body: chatBody }, ctx);
    expect(chatRes).toMatchObject({
      ok: true,
      response: {
        status: 200,
        data: { id: "chatcmpl-proxy-audio" },
      },
    });
    const [chatUrl, chatInit] = fetcher.mock.calls[0]!;
    expect(String(chatUrl)).toBe("https://llm.example.com/v1/chat/completions");
    expect(new Headers(chatInit?.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(chatInit?.body))).toEqual(chatBody);

    const transcribeRes = await mod.proxy!(
      {
        method: "POST",
        endpoint: "/audio/transcriptions",
        body: {
          file: { name: "voice.m4a", content_base64: sampleAudio.toString("base64") },
          language: "en",
        },
      },
      ctx,
    );
    expect(transcribeRes).toMatchObject({
      ok: true,
      response: {
        status: 200,
        data: { text: "Lunch 68 dollars on HSBC" },
      },
    });
    const [mpUrl, mpInit] = fetcher.mock.calls[1]!;
    expect(String(mpUrl)).toBe("https://llm.example.com/v1/audio/transcriptions");
    expect(new Headers(mpInit?.headers).has("content-type")).toBe(false);
    expect(mpInit?.body).toBeInstanceOf(FormData);
    const formData = mpInit?.body as FormData;
    expect(formData.get("model")).toBe("qwen4-local");
    expect(formData.get("language")).toBe("en");
    const uploaded = formData.get("file") as File;
    expect(uploaded.name).toBe("voice.m4a");
    expect(uploaded.type).toBe("audio/mp4");
    expect(Buffer.from(await uploaded.arrayBuffer())).toEqual(sampleAudio);

    const rawMultipart = '--b1\r\nContent-Disposition: form-data; name="model"\r\n\r\nqwen4-local\r\n--b1--\r\n';
    const rawRes = await mod.proxy!(
      {
        method: "POST",
        endpoint: "/audio/transcriptions",
        headers: { "content-type": "multipart/form-data; boundary=b1" },
        body: rawMultipart,
      },
      ctx,
    );
    expect(rawRes).toMatchObject({
      ok: true,
      response: {
        status: 200,
        data: { text: "Raw multipart ok" },
      },
    });
    const [, rawInit] = fetcher.mock.calls[2]!;
    expect(new Headers(rawInit?.headers).get("content-type")).toBe("multipart/form-data; boundary=b1");
    expect(rawInit?.body).toBe(rawMultipart);
  });
});
