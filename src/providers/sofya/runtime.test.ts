import { expect, it, vi } from "vitest";
import { toProviderExecutionError } from "../provider-runtime.ts";
import { sofyaActionHandlers, validateSofyaCredential } from "./runtime.ts";

const apiKey = "sofya_live_test";

function requestOf(fetcher: ReturnType<typeof vi.fn<typeof fetch>>): { url: string; init: RequestInit; body: unknown } {
  const [url, init] = fetcher.mock.calls[0]!;
  return { url: String(url), init: init!, body: init?.body ? JSON.parse(String(init.body)) : undefined };
}

it("searches with a bearer key and sends only the fields that were set", async () => {
  const response = {
    query: "ai agents site:example.com",
    answer: null,
    results: [
      {
        title: "A",
        url: "https://example.com/a",
        content: "Page text",
        description: "Snippet",
        fetched: true,
        content_fetched_at: "2026-12-01T10:00:00Z",
        published_date: "2026-11-30",
        sublinks: [],
        table: {},
      },
    ],
    search_depth: "basic",
    topic: "general",
    elapsed_ms: 2100,
    credits_used: 2,
    credits_remaining: 98,
    altered_query: null,
    relaxed_query: null,
  };
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(response));
  const output = await sofyaActionHandlers.search!(
    { query: "ai agents", max_results: 5, include_domains: ["example.com"], include_answer: false },
    { apiKey, fetcher },
  );
  expect(output).toEqual(response);
  const { url, init, body } = requestOf(fetcher);
  expect(url).toBe("https://sofya.co/v1/search");
  expect(init.method).toBe("POST");
  expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
  expect(body).toEqual({
    query: "ai agents",
    max_results: 5,
    include_domains: ["example.com"],
    include_answer: false,
  });
});

it("forwards every search option", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ results: [] }));
  const input = {
    query: "election results",
    search_depth: "snippets",
    max_results: 20,
    include_answer: true,
    include_domains: ["example.com"],
    exclude_domains: ["example.org"],
    topic: "news",
    freshness: "2026-01-01:2026-03-01",
  };
  await sofyaActionHandlers.search!(input, { apiKey, fetcher });
  expect(requestOf(fetcher).body).toEqual(input);
});

it("fetches pages and returns failed URLs in the same list", async () => {
  const response = {
    results: [
      {
        title: "Page",
        url: "https://example.com/page",
        content: "# Page\n\nBody",
        raw_html: null,
        published_time: null,
        success: true,
        error: null,
        low_content: false,
        notice: null,
      },
      {
        title: "",
        url: "https://example.com/missing",
        content: "",
        raw_html: null,
        published_time: null,
        success: false,
        error: "HTTP 404",
        low_content: false,
        notice: null,
      },
    ],
    credits_used: 1,
    credits_remaining: 97,
  };
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(response));
  const urls = ["https://example.com/page", "https://example.com/missing"];
  const output = await sofyaActionHandlers.fetch!({ urls }, { apiKey, fetcher });
  expect(output).toEqual(response);
  const { url, body } = requestOf(fetcher);
  expect(url).toBe("https://sofya.co/v1/fetch");
  expect(body).toEqual({ urls });
});

it("extracts an answer from one URL", async () => {
  const response = {
    content: "Pro costs $20 per month.",
    url: "https://example.com/pricing",
    credits_used: 5,
    credits_remaining: 92,
    usage: { input_tokens: 1430, output_tokens: 24, content_chars: 4820, low_content: false },
    notice: null,
  };
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(response));
  const input = { url: "https://example.com/pricing", prompt: "What does Pro cost?" };
  const output = await sofyaActionHandlers.extract!(input, { apiKey, fetcher });
  expect(output).toEqual(response);
  const { url, body } = requestOf(fetcher);
  expect(url).toBe("https://sofya.co/v1/extract");
  expect(body).toEqual(input);
});

it("runs research with its optional limits", async () => {
  const response = {
    query: "How do heat pumps work?",
    report: "## Key Findings\n\n- ...",
    sources: [{ title: "A", url: "https://example.com/a", fetched: true, published_date: null }],
    sub_queries: ["heat pump refrigeration cycle"],
    credits_used: 20,
    credits_remaining: 72,
    usage: { input_tokens: 12400, output_tokens: 1850 },
  };
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(response));
  const output = await sofyaActionHandlers.research!(
    { query: "How do heat pumps work?", max_sources: 5, freshness: "year" },
    { apiKey, fetcher },
  );
  expect(output).toEqual(response);
  const { url, body } = requestOf(fetcher);
  expect(url).toBe("https://sofya.co/v1/research");
  expect(body).toEqual({ query: "How do heat pumps work?", max_sources: 5, freshness: "year" });
});

it("reports an empty balance as insufficient credit", async () => {
  const fetcher: typeof fetch = async () =>
    Response.json(
      {
        detail: "Insufficient credits. Required: 2, available: 0",
        error: "insufficient_credits",
        credits_required: 2,
        credits_available: 0,
        top_up_url: "https://sofya.co/dashboard",
      },
      { status: 402 },
    );
  await expect(sofyaActionHandlers.search!({ query: "query" }, { apiKey, fetcher })).rejects.toMatchObject({
    status: 402,
    code: "insufficient_credit",
    message: "Insufficient credits. Required: 2, available: 0",
  });
});

it("does not report a key limit as insufficient credit", async () => {
  const fetcher: typeof fetch = async () =>
    Response.json({ detail: "This key reached its monthly limit", error: "key_cap_reached" }, { status: 402 });
  const error = await sofyaActionHandlers.search!({ query: "query" }, { apiKey, fetcher }).catch((e: unknown) => e);
  expect(error).toMatchObject({ status: 402, message: "This key reached its monthly limit" });
  // The classification must survive the shared adapter, which turns an uncoded 402 into insufficient_credit.
  expect(toProviderExecutionError(error, "fallback")).toMatchObject({
    ok: false,
    error: { code: "rate_limited", message: "This key reached its monthly limit" },
  });
});

it("joins the field errors of a rejected parameter", async () => {
  const fetcher: typeof fetch = async () =>
    Response.json(
      {
        detail: [
          { type: "literal_error", loc: ["body", "topic"], msg: "Input should be 'general' or 'news'" },
          { type: "too_long", loc: ["body", "include_domains"], msg: "List should have at most 10 items" },
        ],
      },
      { status: 422 },
    );
  await expect(sofyaActionHandlers.search!({ query: "query" }, { apiKey, fetcher })).rejects.toMatchObject({
    status: 422,
    message: "topic: Input should be 'general' or 'news'; include_domains: List should have at most 10 items",
  });
});

it("keeps Retry-After on a rate limit", async () => {
  const fetcher: typeof fetch = async () =>
    Response.json({ detail: "Rate limit exceeded" }, { status: 429, headers: { "retry-after": "2" } });
  await expect(
    sofyaActionHandlers.fetch!({ urls: ["https://example.com"] }, { apiKey, fetcher }),
  ).rejects.toMatchObject({ status: 429, message: "Rate limit exceeded", details: { retryAfterSeconds: 2 } });
});

it("reports a rejected key during validation as an input error", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ detail: "Invalid API key", error: "unauthorized" }, { status: 401 }),
  );
  await expect(validateSofyaCredential({ apiKey }, { fetcher })).rejects.toMatchObject({
    status: 400,
    message: "Invalid API key",
  });
  const { url, init } = requestOf(fetcher);
  expect(url).toBe("https://sofya.co/v1/billing/balance");
  expect(init.method).toBe("GET");
});

it("accepts a valid key", async () => {
  const fetcher: typeof fetch = async () => Response.json({ credits: 100 });
  await expect(validateSofyaCredential({ apiKey }, { fetcher })).resolves.toMatchObject({
    profile: { accountId: "sofya-api-key", displayName: "Sofya API Key" },
  });
});
