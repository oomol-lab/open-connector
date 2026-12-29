import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupProviderFetchTest } from "../provider-test-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "sgai_test_123",
  values: { apiKey: "sgai_test_123" },
  metadata: {},
  profile: { accountId: "scrapegraphai-api-key", displayName: "ScrapeGraphAI API Key", grantedScopes: [] },
};

const context: ExecutionContext = { getCredential: async () => apiKeyCredential };

beforeEach(setupProviderFetchTest);

describe("scrape_graph_ai provider executors", () => {
  it("preserves HTTP status and non-JSON error body instead of failing with invalid JSON", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("Rate limit exceeded", {
          status: 429,
          headers: { "content-type": "text/plain" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["scrape_graph_ai.get_credits"]!({}, context);

    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "Rate limit exceeded",
      },
    });
  });

  it("preserves non-JSON error response body in apiKey credential validator", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("Unauthorized proxy error", {
          status: 401,
          headers: { "content-type": "text/plain" },
        }),
    );

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "sgai_test_123", values: {} },
        { fetcher: fetcher as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: "Unauthorized proxy error",
    });
  });

  it("maps TimeoutError to 504 instead of 502", async () => {
    const timeoutError = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const fetcher = vi.fn(async () => {
      throw timeoutError;
    });
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["scrape_graph_ai.get_credits"]!({}, context);

    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "ScrapeGraphAI request timed out",
      },
    });
  });

  it("extracts structured JSON errors, falls back on empty error bodies, and rejects invalid JSON on 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { type: "rate_limited", message: "Quota exceeded" } }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const structured = await executors["scrape_graph_ai.get_credits"]!({}, context);
    expect(structured).toMatchObject({
      ok: false,
      error: {
        message: "Quota exceeded",
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 503 })),
    );
    const empty = await executors["scrape_graph_ai.get_credits"]!({}, context);
    expect(empty).toMatchObject({
      ok: false,
      error: {
        message: "ScrapeGraphAI request failed with status 503",
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json", { status: 200, headers: { "content-type": "text/plain" } })),
    );
    const invalidOk = await executors["scrape_graph_ai.get_credits"]!({}, context);
    expect(invalidOk).toMatchObject({
      ok: false,
      error: {
        message: "ScrapeGraphAI returned invalid JSON",
      },
    });
  });
});
