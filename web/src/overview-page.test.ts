import type { RunLogStats } from "../../src/server/storage/runtime-store";
import type { ActionDefinition, AppData, ProviderDefinition, RunLog } from "./model";

import { I18nProvider } from "@embra/i18n/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { createAppI18n } from "./i18n";
import { createOverviewActivity } from "./overview-call-trend";
import { OverviewContent, OverviewPage } from "./overview-page";

describe("OverviewPage", () => {
  it("uses the same retained counts for recent services, run health and trend beyond the first 50 runs", () => {
    const data = {
      ...overviewData,
      runs: Array.from({ length: 50 }, (_, index) => ({
        ...run(String(index), true),
        service: "github",
        actionId: "github.catalog_entry",
      })),
      runsNextCursor: "more",
    };
    const markup = renderOverview(stats, data);
    expect(markup).toContain("Total: 123 · Failed: 2");
    expect(markup).toContain("Needs attention");
    expect(markup).toMatch(/Run Health<\/span><strong[^>]*>2<\/strong>/);
    expect(markup).toContain("Failures in the last 30 days");
    const recent = markup.split("overview-recent-calls-panel")[1]!;
    expect(recent).toContain("Recent Calls");
    expect(recent).toContain('href="/runs?service=github"');
    expect(recent).toContain("GitHub");
    expect(recent).toContain("102 calls");
    expect(recent).toContain("8 calls");
    expect(recent).toContain('href="/runs?service=clock"');
    expect(recent).not.toContain("50 calls");
  });

  it("shows the seven most recent services even when the most called service is older", () => {
    const buckets = Array.from({ length: 8 }, (_, index) => ({
      date: "2026-07-06",
      service: `service${index + 1}`,
      total: index + 1,
      failed: 0,
      durationMs: 0,
    }));
    const markup = renderOverview({ ...stats, buckets }, overviewData, 7);
    expect(markup).toContain("Last 7 days");
    expect(markup).toContain("Failures in the last 7 days");
    expect(markup.match(/class="overview-recent-call-row"/g) ?? []).toHaveLength(7);
    expect(markup).toContain('href="/runs?service=service7"');
    expect(markup).not.toContain('href="/runs?service=service8"');
    expect(markup.indexOf("service=service1")).toBeLessThan(markup.indexOf("service=service7"));
    expect(markup).toContain("Total: 36");
  });

  it("does not fall back to the first page while loading or when statistics fail", () => {
    const loading = renderOverview();
    expect(loading).toContain("Tool Call Trend");
    expect(loading).toContain("Last 30 days");
    expect(loading).toContain("Loading call statistics");
    const error = renderOverview(null);
    expect(error).toContain("Couldn’t load call statistics");
    expect(error).toContain("Unavailable");
    for (const markup of [loading, error]) {
      expect(markup).toMatch(/Run Health<\/span><strong[^>]*>—<\/strong>/);
      expect(markup).not.toContain("Needs attention");
      expect(markup).not.toContain("overview-recent-call-row");
      expect(markup).not.toContain("No recent calls");
    }
  });

  it("ranks the entire range, zero-fills gaps and stacks every remaining service under Other", () => {
    const trend = createOverviewActivity(stats, overviewData.providers, "Other");
    expect(trend.series.map(({ name, total }) => [name, total])).toEqual([
      ["GitHub", 102],
      ["gmail", 8],
      ["other", 6],
      ["notion", 4],
      ["Other", 3],
    ]);
    expect(trend.days).toEqual([
      { tick: "07/04", series0: 52, series1: 8, series2: 6, series3: 0, other: 2 },
      { tick: "07/05", series0: 0, series1: 0, series2: 0, series3: 0, other: 0 },
      { tick: "07/06", series0: 50, series1: 0, series2: 0, series3: 4, other: 1 },
    ]);
    expect(trend).toMatchObject({ total: 123, failed: 2, averageMs: 10 });
    const chart = renderOverview(stats);
    expect(chart).toContain("102 calls");
    expect(chart).toContain("Total: 123");
    expect(chart).not.toContain("retention limit");
    expect(chart).not.toMatch(/<a class="overview-call-trend-legend-row" href=/);
    expect(renderOverview({ ...stats, retentionLimit: 123 })).toContain("Earlier calls may be missing");
  });

  it("combines daily counts into distinct calendar months over a year", () => {
    const dates = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2025, 6, 7 + i)).toISOString().slice(0, 10));
    const buckets = [
      ...stats.buckets,
      { date: "2025-07-31", service: "clock", total: 2, failed: 0, durationMs: 0 },
      { date: "2025-07-07", service: "github", total: 5, failed: 0, durationMs: 0 },
    ];
    const trend = createOverviewActivity({ ...stats, dates, buckets }, [], "Other");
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

  it("shows zero failures and empty panels when all runs are outside the selected window", () => {
    const markup = renderOverview({ ...stats, buckets: [] });
    expect(markup).toContain("No call trend yet");
    expect(markup).toContain("No recent calls");
    expect(markup).toMatch(/Run Health<\/span><strong[^>]*>0<\/strong>/);
    expect(markup).not.toContain("Needs attention");
  });
});

const stats: RunLogStats = {
  dates: ["2026-07-04", "2026-07-05", "2026-07-06"],
  retentionLimit: 5000,
  buckets: [
    { date: "2026-07-06", service: "github", total: 50, failed: 0, durationMs: 0 },
    { date: "2026-07-06", service: "notion", total: 4, failed: 1, durationMs: 0 },
    { date: "2026-07-06", service: "clock", total: 1, failed: 0, durationMs: 0 },
    { date: "2026-07-04", service: "github", total: 52, failed: 1, durationMs: 1000 },
    { date: "2026-07-04", service: "gmail", total: 8, failed: 0, durationMs: 230 },
    { date: "2026-07-04", service: "other", total: 6, failed: 0, durationMs: 0 },
    { date: "2026-07-04", service: "slack", total: 2, failed: 0, durationMs: 0 },
  ],
};

function renderOverview(stats?: RunLogStats | null, data: AppData = overviewData, days = 30): string {
  const page =
    stats === undefined
      ? createElement(OverviewPage, { data, onRefresh() {} })
      : createElement(OverviewContent, { data, onRefresh() {}, stats, days, onDaysChange() {} });
  return renderToStaticMarkup(
    createElement(I18nProvider, { i18n: createAppI18n("en") }, createElement(MemoryRouter, {}, page)),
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
