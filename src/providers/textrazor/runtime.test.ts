import { describe, expect, it, vi } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { textrazorActionHandlers, validateTextrazorApiKey } from "./runtime.ts";

describe("textrazor runtime error handling", () => {
  it("preserves non-JSON error bodies instead of falling back after consuming the stream", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>502 Bad Gateway</html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
    );

    await expect(textrazorActionHandlers.account_info({}, { apiKey: "tr-test-key", fetcher })).rejects.toMatchObject({
      status: 502,
      message: "<html>502 Bad Gateway</html>",
      details: "<html>502 Bad Gateway</html>",
    });
  });

  it("extracts structured JSON error messages and preserves the parsed payload", async () => {
    const payload = { error: "Invalid API key" };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(validateTextrazorApiKey({ apiKey: "bad-key", fetcher })).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ProviderRequestError);
      expect(err).toMatchObject({
        status: 400,
        message: "Invalid API key",
        details: payload,
      });
      return true;
    });
  });

  it("falls back to status message when the error body is empty", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("", {
        status: 503,
      }),
    );

    await expect(textrazorActionHandlers.account_info({}, { apiKey: "tr-test-key", fetcher })).rejects.toMatchObject({
      status: 503,
      message: "textrazor request failed with 503",
      details: "textrazor request failed with 503",
    });
  });

  it("falls back to status message for non-object JSON error payloads", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("null", {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(textrazorActionHandlers.account_info({}, { apiKey: "tr-test-key", fetcher })).rejects.toMatchObject({
      status: 500,
      message: "textrazor request failed with 500",
      details: "textrazor request failed with 500",
    });
  });
});
