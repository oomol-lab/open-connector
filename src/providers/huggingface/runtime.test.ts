import type { HuggingfaceActionContext } from "./runtime.shared.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { generateHuggingfaceChatCompletion, generateHuggingfaceEmbeddings } from "./runtime.shared.ts";

function delayedContext(delayMs: number, body: unknown): HuggingfaceActionContext {
  const fetcher = (_url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(Response.json(body)), delayMs);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  return { authType: "api_key", accessToken: "test-token", fetcher };
}

describe("Hugging Face inference timeout", () => {
  afterEach(() => vi.useRealTimers());

  it("waits for a chat completion that takes longer than 30 seconds", async () => {
    vi.useFakeTimers();
    const context = delayedContext(60_000, {
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 1,
      model: "test-model",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    });
    const result = expect(
      generateHuggingfaceChatCompletion({ model: "test-model", messages: [{ role: "user", content: "hi" }] }, context),
    ).resolves.toMatchObject({ id: "chatcmpl-1" });

    await vi.advanceTimersByTimeAsync(60_000);
    await result;
  });

  it("waits for embeddings that take longer than 30 seconds", async () => {
    vi.useFakeTimers();
    const result = expect(
      generateHuggingfaceEmbeddings({ inputs: ["hi"] }, delayedContext(60_000, [[0.1, 0.2]])),
    ).resolves.toMatchObject({ dimensions: 2 });

    await vi.advanceTimersByTimeAsync(60_000);
    await result;
  });
});
