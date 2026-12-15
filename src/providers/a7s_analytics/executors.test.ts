import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../../core/aws-sigv4.ts";
import { validateActionInput } from "../../core/validation.ts";
import { buildExampleInput } from "../../server/api/action-example.ts";
import { a7sAnalyticsActions } from "./actions.ts";
import { credentialValidators, executors, proxy } from "./executors.ts";

const apiKey = "a7s_test_workspace_key";
const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey,
  values: {},
  profile: { accountId: "a7s:ws_7Hq2Lr0m", displayName: "A7s Analytics · ws_7Hq2Lr0m", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("A7s Analytics (A7s.ai)", () => {
  it("generates schema-valid example inputs for all 10 actions", () => {
    expect(a7sAnalyticsActions).toHaveLength(10);
    for (const action of a7sAnalyticsActions) {
      const example = buildExampleInput(action.inputSchema);
      expect(validateActionInput(action, example).valid, action.id).toBe(true);
    }
  });

  it("lists workspace sites via GET /api/sites", async () => {
    const responseBody = {
      data: [
        {
          id: "st_4f9k2m",
          domain: "example.com",
          name: "Example",
          timezone: "Asia/Shanghai",
          workspaceId: "ws_7Hq2Lr0m",
        },
      ],
    };
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://a7s.ai/api/sites");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
      return Response.json(responseBody);
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(executors["a7s_analytics.list_sites"]!({}, context)).resolves.toEqual({
      ok: true,
      output: responseBody,
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("queries top stats with repeated filter params and ignores unknown fields", async () => {
    const responseBody = {
      data: {
        visitors: 1200,
        pageviews: 3400,
        aiVisits: 500,
        aiShare: 0.1282,
        aiReferredVisitors: 90,
        revenueUsd: 420,
      },
      meta: { siteId: "st_4f9k2m", source: "events", hasRevenue: true },
    };
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = new URL(url.toString());
      expect(parsed.origin + parsed.pathname).toBe("https://a7s.ai/api/sites/st_4f9k2m/stats/top");
      expect(init?.method).toBe("GET");
      expect(parsed.searchParams.get("period")).toBe("7d");
      expect(parsed.searchParams.get("compare")).toBe("dow");
      expect(parsed.searchParams.get("lens")).toBe("human");
      expect(parsed.searchParams.getAll("filter")).toEqual(["country:is:US", "page:contains:/docs"]);
      expect(parsed.searchParams.has("unknownParam")).toBe(false);
      return Response.json(responseBody);
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["a7s_analytics.get_top_stats"]!(
        {
          site_id: "st_4f9k2m",
          period: "7d",
          compare: "dow",
          lens: "human",
          filters: ["country:is:US", "page:contains:/docs"],
          unknownParam: "ignored",
        },
        context,
      ),
    ).resolves.toEqual({ ok: true, output: responseBody });
  });

  it("queries timeseries with custom date range, metric, interval, and filters", async () => {
    const responseBody = {
      data: [{ t: "2026-12-01", human: 210, ai: 45 }],
      meta: { siteId: "st_4f9k2m", source: "events" },
    };
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      const parsed = new URL(url.toString());
      expect(parsed.origin + parsed.pathname).toBe("https://a7s.ai/api/sites/st_4f9k2m/stats/timeseries");
      expect(parsed.searchParams.get("from")).toBe("2026-12-01");
      expect(parsed.searchParams.get("to")).toBe("2026-12-07");
      expect(parsed.searchParams.get("metric")).toBe("pageviews");
      expect(parsed.searchParams.get("interval")).toBe("day");
      expect(parsed.searchParams.get("lens")).toBe("all");
      expect(parsed.searchParams.getAll("filter")).toEqual(["channel:is:ai"]);
      return Response.json(responseBody);
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["a7s_analytics.get_timeseries"]!(
        {
          site_id: "st_4f9k2m",
          from: "2026-12-01",
          to: "2026-12-07",
          metric: "pageviews",
          interval: "day",
          lens: "all",
          filters: ["channel:is:ai"],
        },
        context,
      ),
    ).resolves.toEqual({ ok: true, output: responseBody });
  });

  it("queries breakdown with dim, propKey, pagination, search, orderBy, and repeated filters", async () => {
    const responseBody = {
      data: [{ key: "plan_pro", visitors: 80, pageviews: 120, aiVisits: 0, revenueUsd: null }],
      meta: { siteId: "st_4f9k2m", source: "events" },
    };
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      const parsed = new URL(url.toString());
      expect(parsed.origin + parsed.pathname).toBe("https://a7s.ai/api/sites/st_4f9k2m/stats/breakdown");
      expect(parsed.searchParams.get("dim")).toBe("prop_key");
      expect(parsed.searchParams.get("propKey")).toBe("plan");
      expect(parsed.searchParams.get("period")).toBe("realtime");
      expect(parsed.searchParams.get("lens")).toBe("human");
      expect(parsed.searchParams.get("limit")).toBe("25");
      expect(parsed.searchParams.get("offset")).toBe("10");
      expect(parsed.searchParams.get("search")).toBe("pro");
      expect(parsed.searchParams.get("orderBy")).toBe("pageviews");
      expect(parsed.searchParams.getAll("filter")).toEqual(["quality:is:trusted", "page:is_not:/admin"]);
      return Response.json(responseBody);
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["a7s_analytics.get_breakdown"]!(
        {
          site_id: "st_4f9k2m",
          dim: "prop_key",
          propKey: "plan",
          period: "realtime",
          lens: "human",
          limit: 25,
          offset: 10,
          search: "pro",
          orderBy: "pageviews",
          filters: ["quality:is:trusted", "page:is_not:/admin"],
        },
        context,
      ),
    ).resolves.toEqual({ ok: true, output: responseBody });
  });

  it("queries ai-readers, realtime, revenue, and sessions (including null sessions)", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL) => {
      const parsed = new URL(url.toString());
      requests.push(parsed.pathname + parsed.search);
      if (parsed.pathname.endsWith("/stats/sessions")) {
        return Response.json({ data: null, meta: { siteId: "st_4f9k2m", dailyOnly: true, source: "daily" } });
      }
      if (parsed.pathname.endsWith("/stats/realtime")) {
        return Response.json({ data: { activeVisitors: 12, activeAi: 3 }, meta: { siteId: "st_4f9k2m" } });
      }
      return Response.json({ data: [], meta: { siteId: "st_4f9k2m" } });
    });

    await expect(
      executors["a7s_analytics.get_ai_readers"]!(
        { site_id: "st_4f9k2m", period: "30d", lens: "ai", filters: ["agent:contains:GPT"] },
        context,
      ),
    ).resolves.toMatchObject({ ok: true, output: { data: [] } });

    await expect(executors["a7s_analytics.get_realtime"]!({ site_id: "st_4f9k2m" }, context)).resolves.toMatchObject({
      ok: true,
      output: { data: { activeVisitors: 12, activeAi: 3 } },
    });

    await expect(
      executors["a7s_analytics.get_revenue"]!(
        { site_id: "st_4f9k2m", by: "channel", period: "month", lens: "human" },
        context,
      ),
    ).resolves.toMatchObject({ ok: true, output: { data: [] } });

    await expect(
      executors["a7s_analytics.get_sessions"]!({ site_id: "st_4f9k2m", period: "year", compare: "yoy" }, context),
    ).resolves.toEqual({
      ok: true,
      output: { data: null, meta: { siteId: "st_4f9k2m", dailyOnly: true, source: "daily" } },
    });

    expect(requests).toEqual([
      "/api/sites/st_4f9k2m/stats/ai-readers?period=30d&lens=ai&filter=agent%3Acontains%3AGPT",
      "/api/sites/st_4f9k2m/stats/realtime",
      "/api/sites/st_4f9k2m/stats/revenue?by=channel&period=month&lens=human",
      "/api/sites/st_4f9k2m/stats/sessions?period=year&compare=yoy",
    ]);
  });

  it("queries Google Search Console and Cloudflare edge analytics with view-specific parameters", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL) => {
      const parsed = new URL(url.toString());
      requests.push(parsed.pathname + parsed.search);
      return Response.json({ data: [{ key: "/docs" }], meta: { siteId: "st_4f9k2m" } });
    });

    await expect(
      executors["a7s_analytics.get_gsc"]!(
        {
          site_id: "st_4f9k2m",
          view: "queries",
          period: "30d",
          limit: 50,
          offset: 20,
          search: "analytics",
          page: "/docs",
          orderBy: "clicks",
        },
        context,
      ),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      executors["a7s_analytics.get_cloudflare"]!(
        {
          site_id: "st_4f9k2m",
          view: "paths",
          kind: "ai_crawl",
          from: "2026-12-01",
          to: "2026-12-10",
          limit: 100,
        },
        context,
      ),
    ).resolves.toMatchObject({ ok: true });

    expect(requests).toEqual([
      "/api/sites/st_4f9k2m/stats/gsc?view=queries&period=30d&limit=50&offset=20&search=analytics&page=%2Fdocs&orderBy=clicks",
      "/api/sites/st_4f9k2m/stats/cloudflare?view=paths&kind=ai_crawl&from=2026-12-01&to=2026-12-10&limit=100",
    ]);
  });

  it("rejects invalid site_id, incomplete or invalid date ranges, blank filters, and misplaced cloudflare kind locally", async () => {
    const fetcher = vi.fn(async () => Response.json({ data: {} }));
    vi.stubGlobal("fetch", fetcher);

    for (const badSiteId of ["   ", "st_1/extra", "..", "st_1..2", "st_1\\bad", "st_1?foo=1", "st_1#hash"]) {
      await expect(executors["a7s_analytics.get_realtime"]!({ site_id: badSiteId }, context)).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    }

    await expect(
      executors["a7s_analytics.get_top_stats"]!({ site_id: "st_1", from: "2026-12-01" }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: 'Both "from" and "to" are required when specifying a custom date range.',
      },
    });

    await expect(
      executors["a7s_analytics.get_top_stats"]!({ site_id: "st_1", to: "2026-12-07" }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });

    await expect(
      executors["a7s_analytics.get_top_stats"]!({ site_id: "st_1", from: "2026-02-30", to: "2026-03-01" }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });

    await expect(
      executors["a7s_analytics.get_top_stats"]!({ site_id: "st_1", from: "2026-12-10", to: "2026-12-01" }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: '"to" must not be earlier than "from".' },
    });

    await expect(
      executors["a7s_analytics.get_top_stats"]!({ site_id: "st_1", filters: ["country:is:US", "   "] }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });

    await expect(
      executors["a7s_analytics.get_cloudflare"]!({ site_id: "st_1", view: "summary", kind: "ai_crawl" }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: '"kind" is only supported when "view" is "paths".' },
    });

    expect(fetcher).not.toHaveBeenCalled();
  });

  it("validates API keys via /api/sites with workspace profile and 0-site hash fallback", async () => {
    const multiSiteFetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://a7s.ai/api/sites");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
      return Response.json({
        data: [
          { id: "st_1", domain: "one.example", workspaceId: "ws_7Hq2Lr0m" },
          { id: "st_2", domain: "two.example", workspaceId: "ws_7Hq2Lr0m" },
        ],
      });
    });

    await expect(
      credentialValidators.apiKey!({ apiKey: `  ${apiKey}  `, values: {} }, { fetcher: multiSiteFetcher }),
    ).resolves.toEqual({
      profile: {
        accountId: "a7s:ws_7Hq2Lr0m",
        displayName: "A7s Analytics · ws_7Hq2Lr0m",
      },
      metadata: {
        validationEndpoint: "/sites",
        siteCount: 2,
      },
    });

    const emptyWorkspaceFetcher = vi.fn(async () => Response.json({ data: [] }));
    await expect(
      credentialValidators.apiKey!({ apiKey, values: {} }, { fetcher: emptyWorkspaceFetcher }),
    ).resolves.toEqual({
      profile: {
        accountId: `a7s:key:${sha256Hex(apiKey).slice(0, 16)}`,
        displayName: "A7s Analytics",
      },
      metadata: {
        validationEndpoint: "/sites",
        siteCount: 0,
      },
    });

    await expect(
      credentialValidators.apiKey!({ apiKey: "   ", values: {} }, { fetcher: emptyWorkspaceFetcher }),
    ).rejects.toMatchObject({
      status: 400,
      message: "A7s Analytics (A7s.ai) API key is required.",
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "a7s_bad_key", values: {} },
        {
          fetcher: async () =>
            Response.json(
              { error: { code: "invalid_api_key", message: "API key is invalid or revoked." } },
              { status: 401 },
            ),
        },
      ),
    ).rejects.toMatchObject({
      status: 400,
      code: "invalid_input",
      message: "API key is invalid or revoked. (invalid_api_key)",
    });
  });

  it("parses error envelopes with code and parameter and preserves Retry-After on 429 and 503", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: { code: "invalid_range", message: '"to" must not be earlier than "from".', parameter: "to" } },
        { status: 400 },
      ),
    );
    await expect(executors["a7s_analytics.get_top_stats"]!({ site_id: "st_1" }, context)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: '"to" must not be earlier than "from". (invalid_range, parameter: to)',
        details: {
          status: 400,
          details: {
            error: { code: "invalid_range", parameter: "to" },
          },
        },
      },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json({ error: { code: "invalid_api_key", message: "API key revoked." } }, { status: 401 }),
    );
    await expect(executors["a7s_analytics.list_sites"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "API key revoked. (invalid_api_key)" },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: { code: "revenue_hidden", message: "Revenue is hidden for this credential." } },
        { status: 403 },
      ),
    );
    await expect(executors["a7s_analytics.get_revenue"]!({ site_id: "st_1" }, context)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: "Revenue is hidden for this credential. (revenue_hidden)",
        details: { status: 403 },
      },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json({ error: { code: "site_not_found", message: "Site not found." } }, { status: 404 }),
    );
    await expect(executors["a7s_analytics.get_top_stats"]!({ site_id: "st_missing" }, context)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: "Site not found. (site_not_found)",
        details: { status: 404 },
      },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: { code: "rate_limited", message: "Too many requests." } },
        { status: 429, headers: { "Retry-After": "15" } },
      ),
    );
    await expect(executors["a7s_analytics.list_sites"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "rate_limited",
        message: "Too many requests. (rate_limited)",
        details: { status: 429, details: { retryAfterSeconds: 15 } },
      },
    });
    await expect(proxy({ method: "GET", endpoint: "/sites" }, context)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "rate_limited",
        message: "Too many requests. (rate_limited)",
        details: { status: 429, details: { retryAfterSeconds: 15 } },
      },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: { code: "unavailable", message: "Statistics temporarily busy." } },
        { status: 503, headers: { "Retry-After": "5" } },
      ),
    );
    await expect(executors["a7s_analytics.get_top_stats"]!({ site_id: "st_1" }, context)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        message: "Statistics temporarily busy. (unavailable)",
        details: { status: 503, details: { retryAfterSeconds: 5 } },
      },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json({ error: { code: "query_timeout", message: "Query exceeded 15 seconds." } }, { status: 504 }),
    );
    await expect(executors["a7s_analytics.get_top_stats"]!({ site_id: "st_1" }, context)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        message: "Query exceeded 15 seconds. (query_timeout)",
        details: { status: 504 },
      },
    });
  });

  it("reports malformed upstream payloads as provider errors", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ data: [{ domain: "missing-id.example" }] }));
    await expect(executors["a7s_analytics.list_sites"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "A7s Analytics (A7s.ai) site list entry is missing a non-empty id" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ meta: { siteId: "st_1" } }));
    await expect(executors["a7s_analytics.get_realtime"]!({ site_id: "st_1" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "A7s Analytics (A7s.ai) realtime stats response is missing data" },
    });
  });

  it("allows GET /sites and /sites/{site_id}/stats/{name} through proxy and blocks non-GET or disallowed paths", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
      return Response.json({ data: { url: url.toString() } });
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(proxy({ method: "GET", endpoint: "/sites" }, context)).resolves.toMatchObject({
      ok: true,
      response: { status: 200, data: { data: { url: "https://a7s.ai/api/sites" } } },
    });

    await expect(
      proxy({ method: "GET", endpoint: "/sites/st_1/stats/top", query: { period: "7d" } }, context),
    ).resolves.toMatchObject({
      ok: true,
      response: { status: 200, data: { data: { url: "https://a7s.ai/api/sites/st_1/stats/top?period=7d" } } },
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockClear();

    await expect(proxy({ method: "POST", endpoint: "/sites" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "A7s Analytics (A7s.ai) proxy only supports GET requests." },
    });

    await expect(proxy({ method: "DELETE", endpoint: "/sites/st_1/stats/top" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "A7s Analytics (A7s.ai) proxy only supports GET requests." },
    });

    for (const disallowedEndpoint of ["/admin", "/version", "/sites/st_1/badge.svg", "/sites/st_1/settings"]) {
      await expect(proxy({ method: "GET", endpoint: disallowedEndpoint }, context)).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    }

    await expect(
      proxy({ method: "GET", endpoint: "/sites" }, { getCredential: async () => ({ ...credential, apiKey: "  " }) }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed" },
    });

    expect(fetcher).not.toHaveBeenCalled();
  });
});
