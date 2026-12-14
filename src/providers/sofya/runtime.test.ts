import { expect, it, vi } from "vitest";
import { sofyaActionHandlers, validateSofyaCredential } from "./runtime.ts";

const apiKey = "sofya_live_test";

function requestOf(fetcher: ReturnType<typeof vi.fn<typeof fetch>>): { url: string; init: RequestInit; body: unknown } {
  const [url, init] = fetcher.mock.calls[0]!;
  return { url: String(url), init: init!, body: init?.body ? JSON.parse(String(init.body)) : undefined };
}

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

it("does not request new credentials for an ambiguous 403", async () => {
  const fetcher: typeof fetch = async () => Response.json({ detail: "Unavailable" }, { status: 403 });
  await expect(sofyaActionHandlers.search!({ query: "x" }, { apiKey, fetcher })).rejects.toMatchObject({
    status: 403,
    code: "provider_error",
  });
});
