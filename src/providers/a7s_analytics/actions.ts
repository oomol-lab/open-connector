import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "a7s_analytics";

const siteIdSchema = s.withExamples(
  s.nonWhitespaceString("Site identifier returned by list_sites (for example st_4f9k2m)."),
  ["st_4f9k2m"],
);

const periodSchema = s.withExamples(
  s.nonWhitespaceString(
    "Named period (today, yesterday, month, year) or day count ending today (such as 7d, 30d, 90d). Defaults to 30d when from and to are omitted.",
  ),
  ["7d", "30d"],
);

const realtimeCapablePeriodSchema = s.withExamples(
  s.nonWhitespaceString(
    "Named period (today, yesterday, month, year, realtime) or day count ending today (such as 7d, 30d, 90d). Use realtime for the last 30 minutes. Defaults to 30d when from and to are omitted.",
  ),
  ["7d", "30d", "realtime"],
);

const fromSchema = s.date("Inclusive start date in the site's time zone (YYYY-MM-DD). Provide together with to.");

const toSchema = s.date(
  "Inclusive end date in the site's time zone (YYYY-MM-DD), at most 3660 days after from. Provide together with from.",
);

const compareSchema = s.stringEnum(
  "Comparison period mode: previous (equal-length prior period, default), dow (same day of week shifted in 7-day multiples), or yoy (same calendar dates one year earlier).",
  ["previous", "dow", "yoy"],
);

const lensSchema = s.stringEnum(
  "Traffic lens: all (people and AI, default), human (people only), or ai (AI clients only).",
  ["all", "human", "ai"],
);

const filtersSchema = s.array(
  "Filter expressions in dimension:operator:value form (operators: is, is_not, contains, is_not_contains), sent as repeated filter query parameters.",
  s.withExamples(s.nonWhitespaceString("Filter expression in dimension:operator:value form."), [
    "country:is:US",
    "page:contains:/docs",
  ]),
);

const breakdownDimensions = [
  "source",
  "channel",
  "campaign",
  "utm_source",
  "utm_medium",
  "utm_content",
  "utm_term",
  "page",
  "entry_page",
  "exit_page",
  "country",
  "region",
  "city",
  "device",
  "browser",
  "browser_version",
  "os",
  "os_version",
  "agent",
  "event",
  "prop_key",
  "quality",
];

const dateRangeSchema = s.looseObject("Inclusive local date range.", {
  from: s.string("Range start date (YYYY-MM-DD)."),
  to: s.string("Range end date (YYYY-MM-DD)."),
  until: s.string("Local cutoff timestamp when comparing an in-progress period."),
});

const statsMetaSchema = s.looseObject("Query metadata describing the evaluated range and backing data source.", {
  siteId: s.string("Site identifier."),
  timezone: s.string("Site IANA time zone."),
  range: dateRangeSchema,
  previousRange: s.nullable(dateRangeSchema),
  dailyOnly: s.boolean("Whether the range fell back to daily totals only."),
  source: s.stringEnum("Backing data source for the query.", ["events", "daily"]),
  rawFrom: s.nullableString("Earliest local date (YYYY-MM-DD) with complete raw events, or null."),
  dailyReason: s.stringEnum("Reason daily totals were used when source is daily.", [
    "retention",
    "pre_live",
    "long_range",
  ]),
  hasRevenue: s.boolean("Whether revenue data is available and visible to this credential."),
});

function statsEnvelopeSchema(description: string, dataSchema: JsonSchema): JsonSchema {
  return s.object(
    description,
    {
      data: dataSchema,
      meta: statsMetaSchema,
    },
    { required: ["data"], additionalProperties: true },
  );
}

const headlineMetricsSchema = s.looseObject("Headline human, AI, and revenue totals.", {
  visitors: s.number("Unique human visitors."),
  pageviews: s.number("Human page views."),
  aiVisits: s.number("Requests from AI crawlers, assistants, and agents."),
  aiShare: s.number("Ratio of AI visits to combined human page views and AI visits (0 to 1)."),
  aiReferredVisitors: s.number("Unique human visitors referred by AI assistants."),
  revenueUsd: s.nullableNumber("Net attributed revenue in US dollars, or null when hidden or unavailable."),
});

export const a7sAnalyticsActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_sites",
    operationType: "read",
    description: "List all sites accessible to the connected A7s Analytics (A7s.ai) workspace API key.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Sites belonging to the connected workspace.",
      {
        data: s.array(
          "Workspace sites.",
          s.looseObject(
            "A tracked site in the workspace.",
            {
              id: s.nonEmptyString("Site identifier used in statistics queries."),
              domain: s.string("Tracked site domain."),
              name: s.string("Display name of the site."),
              timezone: s.string("Site IANA time zone."),
              workspaceId: s.string("Workspace identifier owning the site."),
            },
            { required: ["id"] },
          ),
        ),
      },
      { required: ["data"], additionalProperties: true },
    ),
    followUpActions: ["a7s_analytics.get_top_stats", "a7s_analytics.get_timeseries", "a7s_analytics.get_breakdown"],
  }),
  defineProviderAction(service, {
    name: "get_top_stats",
    operationType: "read",
    description:
      "Get headline visitors, page views, AI visits, AI share, AI-referred visitors, and net revenue with prior-period comparison for an A7s Analytics (A7s.ai) site.",
    inputSchema: s.object(
      "Headline statistics query parameters.",
      {
        site_id: siteIdSchema,
        period: periodSchema,
        from: fromSchema,
        to: toSchema,
        compare: compareSchema,
        lens: lensSchema,
        filters: filtersSchema,
      },
      { required: ["site_id"] },
    ),
    outputSchema: statsEnvelopeSchema(
      "Headline statistics with comparison values and query metadata.",
      s.looseObject("Headline totals and comparison period totals.", {
        visitors: s.number("Unique human visitors."),
        pageviews: s.number("Human page views."),
        aiVisits: s.number("Requests from AI crawlers, assistants, and agents."),
        aiShare: s.number("Ratio of AI visits to combined human page views and AI visits (0 to 1)."),
        aiReferredVisitors: s.number("Unique human visitors referred by AI assistants."),
        revenueUsd: s.nullableNumber("Net attributed revenue in US dollars, or null when hidden or unavailable."),
        previous: s.nullable(headlineMetricsSchema),
      }),
    ),
  }),
  defineProviderAction(service, {
    name: "get_timeseries",
    operationType: "read",
    description:
      "Get time-bucketed human and AI traffic series for an A7s Analytics (A7s.ai) site at hourly, daily, weekly, or monthly intervals.",
    inputSchema: s.object(
      "Time series query parameters.",
      {
        site_id: siteIdSchema,
        period: periodSchema,
        from: fromSchema,
        to: toSchema,
        metric: s.stringEnum("Human series metric (defaults to visitors).", [
          "visitors",
          "pageviews",
          "events",
          "aiReferredVisitors",
          "revenueUsd",
        ]),
        interval: s.stringEnum("Bucket interval: hour (up to 31 days), day (up to 1100 days), week, or month.", [
          "hour",
          "day",
          "week",
          "month",
        ]),
        lens: lensSchema,
        filters: filtersSchema,
      },
      { required: ["site_id"] },
    ),
    outputSchema: statsEnvelopeSchema(
      "Time series points and query metadata.",
      s.array(
        "Ordered time buckets.",
        s.looseObject("Time bucket with human and AI values.", {
          t: s.string("Bucket timestamp or date label."),
          human: s.nullableNumber("Human series value for the bucket."),
          ai: s.nullableNumber("AI visits for the bucket."),
        }),
      ),
    ),
  }),
  defineProviderAction(service, {
    name: "get_breakdown",
    operationType: "read",
    description:
      "Get top dimension values (pages, sources, channels, campaigns, geographies, devices, AI agents, custom events, or traffic quality) for an A7s Analytics (A7s.ai) site.",
    inputSchema: s.object(
      "Dimension breakdown query parameters.",
      {
        site_id: siteIdSchema,
        dim: s.stringEnum("Dimension to group by.", breakdownDimensions),
        period: realtimeCapablePeriodSchema,
        from: fromSchema,
        to: toSchema,
        lens: lensSchema,
        filters: filtersSchema,
        propKey: s.nonWhitespaceString("Custom event property name when breaking down dim=prop_key."),
        limit: s.integer("Maximum rows to return (1 to 1000, default 100).", { minimum: 1, maximum: 1000 }),
        offset: s.nonNegativeInteger("Number of rows to skip for pagination."),
        search: s.nonWhitespaceString("Substring filter applied to dimension values."),
        orderBy: s.stringEnum("Sort metric for returned rows.", ["visitors", "pageviews", "aiVisits"]),
      },
      { required: ["site_id", "dim"] },
    ),
    outputSchema: statsEnvelopeSchema(
      "Breakdown rows and query metadata.",
      s.array(
        "Dimension breakdown rows ordered descending by the selected metric.",
        s.looseObject("Breakdown row.", {
          key: s.string("Dimension value."),
          visitors: s.number("Unique human visitors."),
          pageviews: s.number("Human page views."),
          aiVisits: s.number("AI client requests."),
          revenueUsd: s.nullableNumber(
            "First-touch attributed revenue in US dollars (available for source, channel, landing page, and country).",
          ),
        }),
      ),
    ),
  }),
  defineProviderAction(service, {
    name: "get_ai_readers",
    operationType: "read",
    description:
      "List automated AI crawlers, AI assistants, AI agents, and other bots reading an A7s Analytics (A7s.ai) site.",
    inputSchema: s.object(
      "AI reader query parameters.",
      {
        site_id: siteIdSchema,
        period: realtimeCapablePeriodSchema,
        from: fromSchema,
        to: toSchema,
        lens: lensSchema,
        filters: filtersSchema,
      },
      { required: ["site_id"] },
    ),
    outputSchema: statsEnvelopeSchema(
      "AI reader rows and query metadata.",
      s.array(
        "Automated clients that read the site.",
        s.looseObject("AI reader entry with vendor, class, visits, pages read, and last seen timestamp."),
      ),
    ),
  }),
  defineProviderAction(service, {
    name: "get_realtime",
    operationType: "read",
    description:
      "Get human visitors and AI clients active in the last 5 minutes plus minute-by-minute activity for the last 30 minutes on an A7s Analytics (A7s.ai) site.",
    inputSchema: s.object(
      "Realtime query parameters.",
      {
        site_id: siteIdSchema,
      },
      { required: ["site_id"] },
    ),
    outputSchema: statsEnvelopeSchema(
      "Realtime human and AI activity snapshot.",
      s.looseObject("Active 5-minute counts and 30-minute minute-by-minute activity."),
    ),
  }),
  defineProviderAction(service, {
    name: "get_revenue",
    operationType: "read",
    description:
      "Get net attributed revenue, orders, and refunds grouped by first-touch source, channel, landing page, or country for an A7s Analytics (A7s.ai) site.",
    inputSchema: s.object(
      "Revenue attribution query parameters.",
      {
        site_id: siteIdSchema,
        by: s.stringEnum("First-touch attribution dimension (defaults to source).", [
          "source",
          "channel",
          "page",
          "country",
        ]),
        period: periodSchema,
        from: fromSchema,
        to: toSchema,
        lens: lensSchema,
        filters: filtersSchema,
      },
      { required: ["site_id"] },
    ),
    outputSchema: statsEnvelopeSchema(
      "Attributed revenue breakdown and query metadata.",
      s.array("Revenue attribution rows.", s.looseObject("Attributed revenue row with orders and refunds.")),
    ),
  }),
  defineProviderAction(service, {
    name: "get_sessions",
    operationType: "read",
    description:
      "Get human session quality metrics (visits, views per visit, bounce rate, average duration, and engagement) with comparison period for an A7s Analytics (A7s.ai) site.",
    inputSchema: s.object(
      "Session quality query parameters.",
      {
        site_id: siteIdSchema,
        period: periodSchema,
        from: fromSchema,
        to: toSchema,
        compare: compareSchema,
        lens: lensSchema,
        filters: filtersSchema,
      },
      { required: ["site_id"] },
    ),
    outputSchema: statsEnvelopeSchema(
      "Human session quality metrics and query metadata.",
      s.nullable(
        s.looseObject(
          "Session quality metrics with comparison values, or null when the range falls outside raw event retention.",
        ),
      ),
    ),
  }),
  defineProviderAction(service, {
    name: "get_gsc",
    operationType: "read",
    description:
      "Get Google Search Console organic search metrics, top queries, landing pages joined with A7s Analytics (A7s.ai) traffic and revenue, and automated SEO opportunity radars.",
    inputSchema: s.object(
      "Google Search Console query parameters.",
      {
        site_id: siteIdSchema,
        view: s.stringEnum("Google Search Console report view (defaults to summary).", [
          "summary",
          "timeseries",
          "queries",
          "pages",
          "countries",
          "devices",
          "opportunities",
        ]),
        period: periodSchema,
        from: fromSchema,
        to: toSchema,
        limit: s.integer("Maximum rows to return (1 to 1000).", { minimum: 1, maximum: 1000 }),
        offset: s.nonNegativeInteger("Number of rows to skip for pagination."),
        search: s.nonWhitespaceString("Substring filter for queries or pages."),
        page: s.nonWhitespaceString("Filter queries to a specific page path when view is queries."),
        orderBy: s.stringEnum("Sort metric for returned rows.", ["clicks", "impressions", "ctr", "position"]),
      },
      { required: ["site_id"] },
    ),
    outputSchema: statsEnvelopeSchema(
      "Google Search Console metrics and query metadata.",
      s.anyOf("Google Search Console data shaped according to the selected view.", [
        s.looseObject("Summary or opportunity radar payload."),
        s.array("Ordered Google Search Console rows.", s.looseObject("A Google Search Console row.")),
      ]),
    ),
  }),
  defineProviderAction(service, {
    name: "get_cloudflare",
    operationType: "read",
    description:
      "Get archived Cloudflare edge traffic, cache hit ratio, non-JS AI crawlers, and 4xx/5xx error paths for an A7s Analytics (A7s.ai) site with Cloudflare connected.",
    inputSchema: s.object(
      "Cloudflare edge analytics query parameters.",
      {
        site_id: siteIdSchema,
        view: s.stringEnum("Cloudflare edge report view (defaults to summary).", [
          "summary",
          "timeseries",
          "crawlers",
          "paths",
        ]),
        kind: s.stringEnum("Path category filter when view is paths.", ["ai_crawl", "error_4xx", "error_5xx"]),
        period: periodSchema,
        from: fromSchema,
        to: toSchema,
        limit: s.integer("Maximum rows to return (1 to 1000).", { minimum: 1, maximum: 1000 }),
      },
      { required: ["site_id"] },
    ),
    outputSchema: statsEnvelopeSchema(
      "Cloudflare edge analytics payload and query metadata.",
      s.anyOf("Cloudflare edge data shaped according to the selected view.", [
        s.looseObject("Edge summary payload."),
        s.array("Edge timeseries, crawler, or path rows.", s.looseObject("A Cloudflare edge row.")),
      ]),
    ),
  }),
];
