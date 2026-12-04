import { expect, it, vi } from "vitest";
import { specstreamActionHandlers, validateSpecstreamCredential } from "./runtime.ts";

const apiKey = "test-specstream-key";

it("searches with a bearer key, fast speed by default and repeated domain filters", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      data: {
        request_id: "req_1",
        query: "ai agents",
        sources: [
          {
            url: "https://example.com/a",
            title: "A",
            snippet: "First snippet",
            published: "2026-11-30",
            highlights: ["ignored"],
          },
          { url: "https://example.com/b", title: "B", snippet: "", highlights: ["One.", "Two."], published: null },
          { title: "No URL", snippet: "skipped" },
        ],
      },
    }),
  );
  const output = await specstreamActionHandlers.search!(
    { query: "ai agents", include_domains: ["example.com", "example.org"], news: true },
    { apiKey, fetcher },
  );
  expect(output).toEqual({
    query: "ai agents",
    results: [
      { url: "https://example.com/a", title: "A", snippet: "First snippet", published: "2026-11-30" },
      { url: "https://example.com/b", title: "B", snippet: "One. Two.", published: null },
    ],
  });
  const [url, init] = fetcher.mock.calls[0]!;
  const requestUrl = new URL(String(url));
  expect(`${requestUrl.origin}${requestUrl.pathname}`).toBe("https://api.specstream.ai/v1/web-search");
  expect(init?.method).toBe("GET");
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
  expect(requestUrl.searchParams.get("q")).toBe("ai agents");
  expect(requestUrl.searchParams.get("num")).toBe("10");
  expect(requestUrl.searchParams.get("speed")).toBe("fast");
  expect(requestUrl.searchParams.get("news")).toBe("true");
  expect(requestUrl.searchParams.getAll("include_domains")).toEqual(["example.com", "example.org"]);
  expect(requestUrl.searchParams.has("exclude_domains")).toBe(false);
});

it("maps max_results to num and forwards an explicit speed", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: { sources: [] } }));
  const output = await specstreamActionHandlers.search!(
    { query: "query", max_results: 3, speed: "default" },
    { apiKey, fetcher },
  );
  expect(output).toEqual({ query: "query", results: [] });
  const requestUrl = new URL(String(fetcher.mock.calls[0]![0]));
  expect(requestUrl.searchParams.get("num")).toBe("3");
  expect(requestUrl.searchParams.get("speed")).toBe("default");
});

it("extracts pages as markdown and reports pages that were not read separately", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      data: {
        request_id: "req_2",
        results: [
          {
            url: "https://example.com/page",
            status: "ok",
            title: "Page",
            text: "# Page\n\nBody",
            text_truncated: false,
            published: null,
            final_url: "https://www.example.com/page",
          },
          { url: "https://example.com/slow", status: "failed", reason: "timeout", text: "" },
          { url: "https://example.com/private", status: "blocked", reason: "robots.txt", text: "" },
        ],
      },
    }),
  );
  const urls = ["https://example.com/page", "https://example.com/slow", "https://example.com/private"];
  const output = await specstreamActionHandlers.extract!({ urls }, { apiKey, fetcher });
  expect(output).toEqual({
    results: [
      {
        url: "https://example.com/page",
        final_url: "https://www.example.com/page",
        title: "Page",
        text: "# Page\n\nBody",
        published: null,
      },
    ],
    failed_results: [
      { url: "https://example.com/slow", status: "failed", reason: "timeout" },
      { url: "https://example.com/private", status: "blocked", reason: "robots.txt" },
    ],
  });
  const [url, init] = fetcher.mock.calls[0]!;
  expect(String(url)).toBe("https://api.specstream.ai/v1/extract");
  expect(init?.method).toBe("POST");
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
  expect(JSON.parse(String(init?.body))).toEqual({ urls, format: "markdown" });
});

it("surfaces the error message from an HTTP error envelope", async () => {
  const fetcher: typeof fetch = async () =>
    Response.json({ error: { code: "invalid_params", message: "num must be at most 200" } }, { status: 422 });
  await expect(specstreamActionHandlers.search!({ query: "query" }, { apiKey, fetcher })).rejects.toMatchObject({
    status: 422,
    message: "num must be at most 200",
  });
});

it("rejects a success response without the data envelope", async () => {
  const fetcher: typeof fetch = async () => Response.json({ sources: [] });
  await expect(specstreamActionHandlers.search!({ query: "query" }, { apiKey, fetcher })).rejects.toMatchObject({
    status: 502,
  });
});

it("reports a rejected key during validation as an input error", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ error: { code: "unauthorized", message: "Invalid API key" } }, { status: 401 }),
  );
  await expect(validateSpecstreamCredential({ apiKey }, { fetcher })).rejects.toMatchObject({
    status: 400,
    message: "Invalid API key",
  });
  expect(String(fetcher.mock.calls[0]![0])).toBe("https://api.specstream.ai/v1/me");
});
