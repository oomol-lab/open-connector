import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { generateGeminiContent, waitForGeminiVideo } from "./runtime.ts";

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
  return { apiKey: "test-key", fetcher };
}

describe("Gemini generate_content timeout", () => {
  afterEach(() => vi.restoreAllMocks());

  it("honors the optional timeout input (in seconds)", async () => {
    await expect(generateGeminiContent({ prompt: "hi", timeout: 0.05 }, delayedContext(400))).rejects.toMatchObject({
      status: 504,
    });
  });

  it("keeps the default timeout when none is given", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const result = (await generateGeminiContent({ prompt: "hi" }, delayedContext(100))) as { text?: string };
    expect(result.text).toBe("ok");
    expect(timeout).toHaveBeenCalledWith(10_000);
  });

  it.each([
    [0.0005, 1],
    [1.001, 1001],
    [2.0005, 2001],
    [300, 300_000],
    [0, 10_000],
    [-1, 10_000],
  ])("normalizes %s seconds to %s milliseconds", async (seconds, milliseconds) => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetcher = vi.fn(async () => Response.json({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }));
    await generateGeminiContent({ prompt: "hi", timeout: seconds }, { apiKey: "test-key", fetcher });
    expect(timeout).toHaveBeenCalledWith(milliseconds);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([300.001, 1e308])("rejects oversized timeout %s before fetching", async (timeout) => {
    const fetcher = vi.fn();
    await expect(
      generateGeminiContent({ prompt: "hi", timeout }, { apiKey: "test-key", fetcher }),
    ).rejects.toMatchObject({
      status: 400,
      message: "timeout must not exceed 300 seconds",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Gemini waitForGeminiVideo RAI filtering", () => {
  function videoContext(payload: Record<string, unknown>) {
    return {
      apiKey: "test-key",
      fetcher: vi.fn(async () => Response.json(payload)),
      sleep: vi.fn(async () => {}),
      now: () => 0,
      pollIntervalMs: 10,
      maxWaitMs: 1000,
    };
  }

  it("throws 502 when done without video URLs and without RAI filtering", async () => {
    const context = videoContext({ done: true, response: {} });
    await expect(waitForGeminiVideo({ operation_name: "operations/123" }, context)).rejects.toMatchObject({
      status: 502,
      message: "gemini response did not include a usable video file",
    });
  });

  it("throws 502 when done without video URLs and raiMediaFilteredCount is 0", async () => {
    const context = videoContext({
      done: true,
      metadata: { raiMediaFilteredCount: 0 },
      response: {},
    });
    await expect(waitForGeminiVideo({ operation_name: "operations/123" }, context)).rejects.toMatchObject({
      status: 502,
      message: "gemini response did not include a usable video file",
    });
  });

  it("returns rai_filtering when RAI filter reasons are present", async () => {
    const context = videoContext({
      done: true,
      response: {
        generateVideoResponse: {
          raiMediaFilteredReasons: ["SAFETY"],
          raiMediaFilteredCount: 1,
        },
      },
    });
    await expect(waitForGeminiVideo({ operation_name: "operations/123" }, context)).resolves.toEqual({
      success: false,
      rai_filtering: {
        filtered: true,
        filtered_count: 1,
        filter_reasons: ["SAFETY"],
        message: "Gemini blocked video generation: SAFETY",
      },
    });
  });

  it("returns rai_filtering when positive raiMediaFilteredCount is present without reasons", async () => {
    const context = videoContext({
      done: true,
      response: {
        generateVideoResponse: {
          raiMediaFilteredCount: 2,
        },
      },
    });
    await expect(waitForGeminiVideo({ operation_name: "operations/123" }, context)).resolves.toEqual({
      success: false,
      rai_filtering: {
        filtered: true,
        filtered_count: 2,
        filter_reasons: [],
        message: "Gemini blocked video generation due to RAI filtering.",
      },
    });
  });
});
