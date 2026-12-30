import type { RunLogStats } from "../../src/server/storage/runtime-store";
import type { AppData, ProviderDefinition } from "./model";
import type { ChartConfig } from "@/components/ui/chart";
import type { ReactNode } from "react";

import { useTranslate } from "@embra/i18n/react";
import { ArrowUpRight, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { apiGet } from "./api";
import { EmptyState, InlineError } from "./shared-ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const ranges = [7, 30, 90, 365];
const colors = ["var(--chart-1)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];

export function CallTrendPanel({ data }: { data: AppData }): ReactNode {
  const t = useTranslate();
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<RunLogStats | null>();

  // Each completed console refresh replaces data. Other pages never mount this panel.
  useEffect(() => {
    let cancelled = false;
    setStats(undefined);
    const params = new URLSearchParams({
      days: String(days),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    void apiGet<RunLogStats>(`/api/runs/stats?${params}`).then(
      (result) => {
        if (!cancelled) setStats(result);
      },
      () => {
        if (!cancelled) setStats(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [data, days]);

  return (
    <Card className="list-panel overview-call-trend-panel">
      <div className="table-panel-heading">
        <h2>{t("overview.callTrend")}</h2>
        <div className="flex items-center gap-2">
          <Select value={String(days)} onValueChange={(value) => setDays(Number(value))}>
            <SelectTrigger size="sm" aria-label={t("overview.trendRange")}>
              <SelectValue>{t("overview.trendDays", { count: days })}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {ranges.map((count) => (
                <SelectItem key={count} value={String(count)}>
                  {t("overview.trendDays", { count })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button asChild variant="outline" size="sm">
            <Link to="/runs">
              {t("overview.viewRuns")}
              <ArrowUpRight size={15} />
            </Link>
          </Button>
        </div>
      </div>
      {stats === undefined ? (
        <div className="loading-panel px-4" role="status">
          <Loader2 className="spin" size={16} />
          {t("overview.trendLoading")}
        </div>
      ) : stats === null ? (
        <InlineError message={t("overview.trendFailed")} />
      ) : (
        <CallTrendChart stats={stats} providers={data.providers} />
      )}
    </Card>
  );
}

interface CallTrendChartProps {
  stats: RunLogStats;
  providers: ProviderDefinition[];
}

export function CallTrendChart({ stats, providers }: CallTrendChartProps): ReactNode {
  const t = useTranslate();
  if (stats.buckets.length === 0) {
    return (
      <EmptyState
        title={t("overview.noCallTrendTitle")}
        description={t("overview.noCallTrendDescription")}
        icon={null}
        density="compact"
      />
    );
  }
  const callTrend = createCallTrend(stats, providers, t("overview.trendOther"));
  return (
    <>
      <div className="overview-call-trend-body">
        <ChartContainer config={callTrend.config} className="overview-call-trend-chart">
          <BarChart data={callTrend.days} margin={{ top: 12, right: 8, left: 0, bottom: 0 }}>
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
            {callTrend.series.map((series) => (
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
          {callTrend.series.map((series) => (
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
            total: callTrend.total,
            failed: callTrend.failed,
            duration: callTrend.averageMs,
          })}
        </span>
        {callTrend.total >= stats.retentionLimit && (
          <span>{t("overview.trendRetention", { count: stats.retentionLimit })}</span>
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

interface CallTrend {
  days: { tick: string; [key: string]: string | number }[];
  series: TrendSeries[];
  config: ChartConfig;
  total: number;
  failed: number;
  averageMs: number;
}

/** Rank services over the whole window and keep the long tail in the same stack. */
export function createCallTrend(stats: RunLogStats, providers: ProviderDefinition[], otherLabel: string): CallTrend {
  const names = new Map(providers.map((provider) => [provider.service, provider.displayName]));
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

  const ranked = [...totals]
    .map(([service, count]) => ({ service, name: names.get(service) ?? service, total: count }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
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
    days: [...points].map(([tick, counts]) => ({ tick, ...counts })),
    series,
    config: Object.fromEntries(series.map((item) => [item.dataKey, { label: item.name, color: item.color }])),
    total,
    failed,
    averageMs: total ? Math.round(durationMs / total) : 0,
  };
}
