import { expect, it, vi } from "vitest";
import { olostepActionHandlers, validateOlostepCredential } from "./runtime.ts";

const apiKey = "test-olostep-key";

it("searches with a bearer key and maps the returned links", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      id: "search_1",
      result: {
        links: [
          { url: "https://example.com/a", title: "A", description: "First", published_at: "2026-11-30" },
          { url: "https://example.com/b", title: null, description: null, published_at: null },
          { title: "No URL" },
        ],
      },
    }),
  );
  const output = await olostepActionHandlers.search!(
    { query: "ai agents", limit: 5, include_domains: ["example.com"] },
    { apiKey, fetcher },
  );
  expect(output).toEqual({
    query: "ai agents",
    results: [
      { url: "https://example.com/a", title: "A", description: "First", published_at: "2026-11-30" },
      { url: "https://example.com/b", title: "", description: "", published_at: null },
    ],
  });
  const [url, init] = fetcher.mock.calls[0]!;
  expect(String(url)).toBe("https://api.olostep.com/v1/searches");
  expect(init?.method).toBe("POST");
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
  expect(JSON.parse(String(init?.body))).toEqual({ query: "ai agents", limit: 5, include_domains: ["example.com"] });
});

it("rejects a search response without a links list", async () => {
  for (const payload of [{}, { result: {} }, { result: { links: "none" } }]) {
    const fetcher: typeof fetch = async () => Response.json(payload);
    await expect(olostepActionHandlers.search!({ query: "query" }, { apiKey, fetcher })).rejects.toMatchObject({
      status: 502,
    });
  }
});

it("scrapes a page as markdown by default and forwards page options", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      id: "scrape_1",
      result: {
        markdown_content: "# Page\n",
        markdown_hosted_url: "https://storage.example.com/page.txt",
        size_exceeded: false,
      },
    }),
  );
  const output = await olostepActionHandlers.scrape!(
    { url: "https://example.com", country: "us", wait_before_scraping: 500 },
    { apiKey, fetcher },
  );
  expect(output).toEqual({
    id: "scrape_1",
    url: "https://example.com",
    content: "# Page\n",
    content_url: "https://storage.example.com/page.txt",
    size_exceeded: false,
  });
  const [url, init] = fetcher.mock.calls[0]!;
  expect(String(url)).toBe("https://api.olostep.com/v1/scrapes");
  expect(JSON.parse(String(init?.body))).toEqual({
    url_to_scrape: "https://example.com",
    formats: ["markdown"],
    wait_before_scraping: 500,
    country: "US",
  });
});

it("returns the download URL when the content is too large to return inline", async () => {
  const fetcher: typeof fetch = async () =>
    Response.json({
      id: "scrape_2",
      result: { html_content: null, html_hosted_url: "https://storage.example.com/big.txt", size_exceeded: true },
    });
  const output = await olostepActionHandlers.scrape!(
    { url: "https://example.com/big", format: "html" },
    { apiKey, fetcher },
  );
  expect(output).toMatchObject({
    content: "",
    content_url: "https://storage.example.com/big.txt",
    size_exceeded: true,
  });
});

it("reports a page that came back without the requested content", async () => {
  const fetcher: typeof fetch = async () => Response.json({ id: "scrape_3", result: { markdown_content: null } });
  await expect(
    olostepActionHandlers.scrape!({ url: "https://example.com" }, { apiKey, fetcher }),
  ).rejects.toMatchObject({ status: 502, message: "Olostep returned no markdown content for this page" });
});

it("surfaces the detail of an HTTP error and keeps the retry delay", async () => {
  const fetcher: typeof fetch = async () =>
    Response.json(
      { object: "error", title: "Too many requests", detail: "Slow down." },
      { status: 429, headers: { "retry-after": "7" } },
    );
  await expect(olostepActionHandlers.search!({ query: "query" }, { apiKey, fetcher })).rejects.toMatchObject({
    status: 429,
    message: "Slow down.",
    details: { retryAfterSeconds: 7 },
  });
});

it("validates a key without running a search or scrape", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ schedules: [] }));
  await expect(validateOlostepCredential({ apiKey }, { fetcher })).resolves.toMatchObject({
    profile: { displayName: "Olostep API Key" },
  });
  expect(String(fetcher.mock.calls[0]![0])).toBe("https://api.olostep.com/v1/schedules");
});

it("reports a rejected key during validation as an input error", async () => {
  const fetcher: typeof fetch = async () =>
    Response.json({ title: "Invalid or missing API key", detail: "Your API key is invalid." }, { status: 401 });
  await expect(validateOlostepCredential({ apiKey }, { fetcher })).rejects.toMatchObject({
    status: 400,
    message: "Your API key is invalid.",
  });
});
