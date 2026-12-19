import { describe, expect, it } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { validateTinypngCredential } from "./runtime.ts";

describe("tinypng error handling", () => {
  it("preserves non-JSON error response bodies instead of failing on a consumed stream", async () => {
    const fetcher: typeof fetch = async () =>
      new Response("Upstream gateway timeout", {
        status: 502,
        headers: { "content-type": "text/plain" },
      });

    await expect(validateTinypngCredential({ apiKey: "test-key" }, fetcher)).rejects.toThrowError(
      new ProviderRequestError(502, "Upstream gateway timeout"),
    );
  });

  it("extracts structured JSON error messages", async () => {
    const fetcher: typeof fetch = async () =>
      new Response(JSON.stringify({ error: "Unauthorized", message: "Credentials are invalid." }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });

    await expect(validateTinypngCredential({ apiKey: "bad-key" }, fetcher)).rejects.toThrowError(
      new ProviderRequestError(400, "Credentials are invalid."),
    );
  });

  it("falls back to status message when error body is empty", async () => {
    const fetcher: typeof fetch = async () =>
      new Response("", {
        status: 503,
      });

    await expect(validateTinypngCredential({ apiKey: "test-key" }, fetcher)).rejects.toThrowError(
      new ProviderRequestError(503, "tinypng request failed with 503"),
    );
  });

  it("falls back to status message for non-object JSON error bodies", async () => {
    const fetcher: typeof fetch = async () =>
      new Response('"Rate limited"', {
        status: 429,
        headers: { "content-type": "application/json" },
      });

    await expect(validateTinypngCredential({ apiKey: "test-key" }, fetcher)).rejects.toThrowError(
      new ProviderRequestError(429, "tinypng request failed with 429"),
    );
  });
});
