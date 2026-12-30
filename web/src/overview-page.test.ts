import type { RunLogStats } from "../../src/server/storage/runtime-store";
import type { ActionDefinition, AppData, ProviderDefinition, RunLog } from "./model";

import { I18nProvider } from "@embra/i18n/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { createAppI18n } from "./i18n";
import { CallTrendChart, createCallTrend } from "./overview-call-trend";
import { OverviewPage } from "./overview-page";

describe("OverviewPage", () => {
  it("renders recent calls grouped by provider", () => {
    const markup = renderOverview({
      ...overviewData,
      providers: [...overviewData.providers, provider("gmail", "Gmail", [action("gmail.send_email", true)])],
      runs: [
        { ...run("gmail-1", true), service: "gmail", actionId: "mail.send_email" },
        { ...run("gmail-2", true), service: "gmail", actionId: "mail.list_messages" },
      ],
    });

    expect(markup).toContain("overview-recent-calls-panel");
    expect(markup).toContain("Recent Calls");
    expect(markup).toContain("Gmail");
    expect(markup).toContain("2 calls");
    expect(markup).toMatch(/href="\/runs\?service=gmail"/);
  });

  it("distinguishes recent activity from the chart window when there are more pages", () => {
    const markup = renderOverview({ ...overviewData, runsNextCursor: "more" });
    expect(markup).toContain("Last 6 calls");
    expect(markup).toContain("Failures in last 6 calls");
  });

  it("limits recent calls to seven providers", () => {
    const providers = Array.from({ length: 8 }, (_, index) =>
      provider(`service${index + 1}`, `Service ${index + 1}`, [action(`service${index + 1}.run`, true)]),
    );
    const runs = providers.map((item, index) => ({
      ...run(`service-${index + 1}`, true),
      service: item.service,
      actionId: `${item.service}.run`,
    }));

    const markup = renderOverview({ ...overviewData, providers, runs });

    expect(markup.match(/class="overview-recent-call-row"/g) ?? []).toHaveLength(7);
    expect(markup).toContain("Service 7");
    expect(markup).not.toContain("Service 8");
  });

  it("loads the 30-day trend independently of the recent run page", () => {
    const markup = renderOverview();
    expect(markup).toContain("overview-call-trend-panel");
    expect(markup).toContain("Tool Call Trend");
    expect(markup).toContain("Last 30 days");
    expect(markup).toContain("Loading call trend");
    expect(markup).not.toContain("overview-call-trend-legend-row");
  });

  it("ranks the entire range, zero-fills gaps and stacks every remaining service under Other", () => {
    const trend = createCallTrend(stats, overviewData.providers, "Other");
    expect(trend.series.map(({ name, total }) => [name, total])).toEqual([
      ["GitHub", 102],
      ["gmail", 8],
      ["other", 6],
      ["notion", 4],
      ["Other", 3],
    ]);
    expect(trend.days).toEqual([
      { tick: "07/04", series0: 100, series1: 8, series2: 6, series3: 0, other: 2 },
      { tick: "07/05", series0: 0, series1: 0, series2: 0, series3: 0, other: 0 },
      { tick: "07/06", series0: 2, series1: 0, series2: 0, series3: 4, other: 1 },
    ]);
    expect(trend).toMatchObject({ total: 123, failed: 2, averageMs: 10 });
    const chart = renderChart(stats);
    expect(chart).toContain("102 calls");
    expect(chart).toContain("Total: 123");
    expect(chart).not.toContain("retention limit");
    expect(chart).not.toMatch(/<a class="overview-call-trend-legend-row" href=/);
    expect(renderChart({ ...stats, retentionLimit: 123 })).toContain("Earlier calls may be missing");
  });

  it("combines daily counts into distinct calendar months over a year", () => {
    const dates = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2025, 6, 7 + i)).toISOString().slice(0, 10));
    const buckets = [
      { date: "2025-07-07", service: "github", total: 5, failed: 0, durationMs: 0 },
      { date: "2025-07-31", service: "clock", total: 2, failed: 0, durationMs: 0 },
      ...stats.buckets,
    ];
    const trend = createCallTrend({ ...stats, dates, buckets }, [], "Other");
    expect(trend.days).toHaveLength(13);
    expect(trend.days[0]).toMatchObject({ tick: "2025-07", series0: 5, other: 2 });
    expect(trend.days[1]).toMatchObject({ tick: "2025-08", series0: 0, other: 0 });
    expect(trend.days.at(-1)).toMatchObject({ tick: "2026-07", series0: 102, other: 3 });
  });

  it("renders three capability cell links", () => {
    const markup = renderOverview();

    expect(markup.match(/class="overview-capability-cell"/g) ?? []).toHaveLength(3);
    expect(markup).toMatch(/class="overview-capability-cell" href="\/providers"/);
    expect(markup).toMatch(/class="overview-capability-cell" href="\/actions"/);
    expect(markup).toMatch(/class="overview-capability-cell" href="\/runs"/);
  });

  it("shows recent run failures as run health attention state", () => {
    const markup = renderOverview();

    expect(markup).toContain("Run Health");
    expect(markup).toContain("Recent failures");
    expect(markup).toContain("Needs attention");
  });

  it("shows empty states when there are no runs", () => {
    const markup = renderOverview({ ...overviewData, runs: [] });

    expect(renderChart({ ...stats, buckets: [] })).toContain("No call trend yet");
    expect(markup).toContain("No recent calls");
  });
});

const stats: RunLogStats = {
  dates: ["2026-07-04", "2026-07-05", "2026-07-06"],
  retentionLimit: 5000,
  buckets: [
    { date: "2026-07-04", service: "github", total: 100, failed: 1, durationMs: 1000 },
    { date: "2026-07-04", service: "gmail", total: 8, failed: 0, durationMs: 230 },
    { date: "2026-07-04", service: "other", total: 6, failed: 0, durationMs: 0 },
    { date: "2026-07-04", service: "slack", total: 2, failed: 0, durationMs: 0 },
    { date: "2026-07-06", service: "github", total: 2, failed: 0, durationMs: 0 },
    { date: "2026-07-06", service: "notion", total: 4, failed: 1, durationMs: 0 },
    { date: "2026-07-06", service: "clock", total: 1, failed: 0, durationMs: 0 },
  ],
};

function renderChart(stats: RunLogStats): string {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n: createAppI18n("en") },
      createElement(CallTrendChart, { stats, providers: overviewData.providers }),
    ),
  );
}

function renderOverview(data: AppData = overviewData): string {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n: createAppI18n("en") },
      createElement(MemoryRouter, {}, createElement(OverviewPage, { data, onRefresh() {} })),
    ),
  );
}

const overviewData: AppData = {
  providers: [
    provider("clock", "Clock", [action("clock.now", true)]),
    provider("github", "GitHub", [action("github.catalog_entry", false)]),
  ],
  connections: [{ service: "github", authType: "oauth2", metadata: {} }],
  oauthConfigs: [],
  runtimeTokens: [],
  runs: [
    run("failed", false),
    run("success-1", true),
    run("success-2", true),
    run("success-3", true),
    run("success-4", true),
    run("success-5", true),
  ],
};

function provider(service: string, displayName: string, actions: ActionDefinition[]): ProviderDefinition {
  return {
    service,
    displayName,
    categories: [],
    authTypes: ["no_auth"],
    auth: [{ type: "no_auth" }],
    actions,
  };
}

function action(id: string, locallyExecutable: boolean): ActionDefinition {
  return {
    id,
    service: id.split(".")[0] ?? "service",
    name: id,
    description: "",
    requiredScopes: [],
    inputSchema: {},
    outputSchema: {},
    execution: {
      locallyExecutable,
      catalogOnly: !locallyExecutable,
      requiredAuthTypes: [],
      noAuthRunnable: true,
      needsCredential: false,
    },
  };
}

function run(id: string, ok: boolean): RunLog {
  return {
    id,
    service: ok ? "hackernews" : "notion",
    actionId: ok ? "hackernews.get_best_stories" : "notion.append_block",
    caller: "web",
    startedAt: "2026-07-06T09:00:00.000Z",
    completedAt: "2026-07-06T09:00:00.727Z",
    durationMs: 727,
    ok,
    inputSummary: {},
  };
}
