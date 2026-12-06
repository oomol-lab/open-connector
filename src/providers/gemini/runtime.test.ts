import { describe, expect, it } from "vitest";
import type { ApiKeyProviderContext } from "../provider-executors.ts";
import { generateGeminiContent } from "./runtime.ts";

function delayedContext(delayMs: number): ApiKeyProviderContext {
  const fetcher = (_url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          resolve(
            new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          ),
        delayMs,
      );
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  return { apiKey: "test-key", fetcher } as unknown as ApiKeyProviderContext;
}

describe("Gemini generate_content timeout", () => {
  it("honors the optional timeout input (in seconds)", async () => {
    await expect(generateGeminiContent({ prompt: "hi", timeout: 0.05 }, delayedContext(400))).rejects.toMatchObject({
      status: 504,
    });
  });

  it("keeps the default timeout when none is given", async () => {
    const result = (await generateGeminiContent({ prompt: "hi" }, delayedContext(100))) as { text?: string };
    expect(result.text).toBe("ok");
  });
});
