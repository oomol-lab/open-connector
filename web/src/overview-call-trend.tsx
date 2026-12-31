import type { RunLogStats } from "../../src/server/storage/runtime-store";
import type { ProviderDefinition } from "./model";
import type { ChartConfig } from "@/components/ui/chart";
import type { ReactNode } from "react";

import { useTranslate } from "@embra/i18n/react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";

const colors = ["var(--chart-1)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];

export function CallTrendChart({ activity }: { activity: OverviewActivity }): ReactNode {
  const t = useTranslate();
  return (
    <>
      <div className="overview-call-trend-body">
        <ChartContainer config={activity.config} className="overview-call-trend-chart">
          <BarChart data={activity.days} margin={{ top: 12, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="tick" axisLine={false} tickLine={false} tickMargin={10} minTickGap={18} />
            <YAxis allowDecimals={false} axisLine={false} tickLine={false} tickMargin={10} width="auto" />
            <ChartTooltip
              cursor={{ fill: "color-mix(in oklab, var(--muted) 56%, transparent)" }}
              isAnimationActive={false}
              useTranslate3d
              content={
                <ChartTooltipContent
                  hideZero
                  valueFormatter={(value) => {
                    const count = Number(value);
                    return count === 1 ? t("overview.callCountOne", { count }) : t("overview.callCountMany", { count });
                  }}
                />
              }
            />
            {activity.series.map((series) => (
              <Bar
                key={series.dataKey}
                dataKey={series.dataKey}
                maxBarSize={18}
                fill={`var(--color-${series.dataKey})`}
                activeBar={{ fillOpacity: 0.78 }}
                isAnimationActive={false}
                stackId="calls"
              />
            ))}
          </BarChart>
        </ChartContainer>
        <div className="overview-call-trend-legend" aria-label={t("overview.callTrendLegend")}>
          {activity.series.map((series) => (
            <div key={series.dataKey} className="overview-call-trend-legend-row">
              <span className="overview-call-trend-swatch" style={{ backgroundColor: series.color }} />
              <span>{series.name}</span>
              <strong>
                {series.total === 1
                  ? t("overview.callCountOne", { count: series.total })
                  : t("overview.callCountMany", { count: series.total })}
              </strong>
            </div>
          ))}
        </div>
      </div>

      <div className="overview-call-trend-summary">
        <span>
          {t("overview.trendSummary", {
            total: activity.total,
            failed: activity.failed,
            duration: activity.averageMs,
          })}
        </span>
        {activity.total >= activity.retentionLimit && (
          <span>{t("overview.trendRetention", { count: activity.retentionLimit })}</span>
        )}
      </div>
    </>
  );
}

interface TrendSeries {
  dataKey: string;
  name: string;
  total: number;
  color: string;
}

export interface OverviewActivity {
  recentCalls: { service: string; name: string; total: number; provider?: ProviderDefinition }[];
  retentionLimit: number;
  days: { tick: string; [key: string]: string | number }[];
  series: TrendSeries[];
  config: ChartConfig;
  total: number;
  failed: number;
  averageMs: number;
}

/** Rank services over the whole window and keep the long tail in the same stack. */
export function createOverviewActivity(
  stats: RunLogStats,
  providers: ProviderDefinition[],
  otherLabel: string,
): OverviewActivity {
  const byService = new Map(providers.map((provider) => [provider.service, provider]));
  const totals = new Map<string, number>();
  let total = 0;
  let failed = 0;
  let durationMs = 0;
  for (const bucket of stats.buckets) {
    totals.set(bucket.service, (totals.get(bucket.service) ?? 0) + bucket.total);
    total += bucket.total;
    failed += bucket.failed;
    durationMs += bucket.durationMs;
  }

  // Buckets arrive newest first. Keep that order for recent services, but rank the chart by volume.
  const services = [...totals].map(([service, total]) => {
    const provider = byService.get(service);
    return { service, name: provider?.displayName ?? service, provider, total };
  });
  const ranked = services.toSorted((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const top = ranked.slice(0, colors.length);
  const series: TrendSeries[] = top.map(({ name, total }, index) => ({
    name,
    total,
    dataKey: `series${index}`,
    color: colors[index]!,
  }));
  const keys = new Map(top.map(({ service }, index) => [service, series[index]!.dataKey]));
  if (ranked.length > top.length) {
    const remaining = ranked.slice(top.length).reduce((sum, item) => sum + item.total, 0);
    series.push({ name: otherLabel, total: remaining, dataKey: "other", color: "var(--chart-2)" });
  }

  // A year of single-day bars can be narrower than one pixel. Fold those dates into calendar months.
  const tick = (date: string) => (stats.dates.length > 90 ? date.slice(0, 7) : date.slice(5).replace("-", "/"));
  const points = new Map<string, Record<string, number>>();
  for (const date of stats.dates) {
    points.set(tick(date), Object.fromEntries(series.map(({ dataKey }) => [dataKey, 0])));
  }
  for (const bucket of stats.buckets) {
    const point = points.get(tick(bucket.date))!;
    const key = keys.get(bucket.service) ?? "other";
    point[key] = (point[key] ?? 0) + bucket.total;
  }
  return {
    recentCalls: services.slice(0, 7),
    retentionLimit: stats.retentionLimit,
    days: [...points].map(([tick, counts]) => ({ tick, ...counts })),
    series,
    config: Object.fromEntries(series.map((item) => [item.dataKey, { label: item.name, color: item.color }])),
    total,
    failed,
    averageMs: total ? Math.round(durationMs / total) : 0,
  };
}
