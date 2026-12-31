import type { RunLogStats } from "../../src/server/storage/runtime-store";
import type { AppData, ProviderDefinition } from "./model";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useTranslate } from "@embra/i18n/react";
import { Activity, ArrowRight, ArrowUpRight, Cable, Loader2, RefreshCw, TerminalSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { apiGet } from "./api";
import { createOverviewSummary, sortProviders } from "./model";
import { CallTrendChart, createOverviewActivity } from "./overview-call-trend";
import { EmptyState, InlineError, ProviderIcon } from "./shared-ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

interface OverviewPageProps {
  data: AppData;
  onRefresh(): void;
}

interface CapabilityStatusCellProps {
  icon: LucideIcon;
  providerIcons?: ProviderDefinition[];
  label: string;
  value: string;
  meta: string;
  badgeLabel: string;
  badgeTone: CapabilityStatusBadgeTone;
  to: string;
}

type CapabilityStatusBadgeTone = "success" | "warning" | "neutral";

const capabilityProviderIconLimit = 4;
const ranges = [7, 30, 90, 365];

export function OverviewPage({ data, onRefresh }: OverviewPageProps): ReactNode {
  const [days, setDays] = useState(30);
  const [result, setResult] = useState<{ data: AppData; days: number; stats: RunLogStats | null }>();

  // Each completed console refresh replaces data. Only the overview needs run statistics.
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({
      days: String(days),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    void apiGet<RunLogStats>(`/api/runs/stats?${params}`).then(
      (stats) => {
        if (!cancelled) setResult({ data, days, stats });
      },
      () => {
        if (!cancelled) setResult({ data, days, stats: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [data, days]);

  const stats = result?.data === data && result.days === days ? result.stats : undefined;
  return <OverviewContent data={data} onRefresh={onRefresh} days={days} onDaysChange={setDays} stats={stats} />;
}

interface OverviewContentProps extends OverviewPageProps {
  days: number;
  onDaysChange(days: number): void;
  stats: RunLogStats | null | undefined;
}

export function OverviewContent(props: OverviewContentProps): ReactNode {
  const t = useTranslate();
  const summary = createOverviewSummary(props.data);
  const { days, stats } = props;
  const activity = stats && createOverviewActivity(stats, props.data.providers, t("overview.trendOther"));
  const pending =
    stats === undefined ? (
      <div className="loading-panel px-4" role="status">
        <Loader2 className="spin" size={16} />
        {t("overview.statsLoading")}
      </div>
    ) : stats === null ? (
      <InlineError message={t("overview.statsFailed")} />
    ) : null;
  const connectionsByService = new Map(props.data.connections.map((connection) => [connection.service, connection]));
  const providerIconSources = sortProviders(props.data.providers, connectionsByService).slice(
    0,
    capabilityProviderIconLimit,
  );
  const capabilityCells: CapabilityStatusCellProps[] = [
    {
      icon: Cable,
      providerIcons: providerIconSources,
      label: t("overview.metrics.providers"),
      value: String(summary.providerCount),
      meta: t("overview.availableServices"),
      badgeLabel: summary.providerCount > 0 ? t("overview.ready") : t("overview.unavailable"),
      badgeTone: summary.providerCount > 0 ? "success" : "warning",
      to: "/providers",
    },
    {
      icon: TerminalSquare,
      label: t("overview.metrics.executable"),
      value: String(summary.locallyExecutableActionCount),
      meta: t("overview.localActions"),
      badgeLabel: summary.locallyExecutableActionCount > 0 ? t("overview.ready") : t("overview.unavailable"),
      badgeTone: summary.locallyExecutableActionCount > 0 ? "success" : "warning",
      to: "/actions",
    },
    {
      icon: Activity,
      label: t("overview.metrics.runHealth"),
      value: activity ? String(activity.failed) : "—",
      meta: t("overview.failuresWindow", { count: days }),
      badgeLabel: !activity
        ? stats === null
          ? t("overview.unavailable")
          : t("overview.loading")
        : activity.failed === 0
          ? t("overview.ready")
          : t("overview.needsAttention"),
      badgeTone: !activity ? "neutral" : activity.failed === 0 ? "success" : "warning",
      to: "/runs",
    },
  ];

  return (
    <div className="page-stack overview-page">
      <Card className="runtime-strip">
        <div>
          <strong>{t("overview.runtimeReady")}</strong>
          <span>{t("overview.connectedProviders", { count: summary.connectedCount })}</span>
        </div>
        <div className="overview-controls">
          <Select value={String(days)} onValueChange={(value) => props.onDaysChange(Number(value))}>
            <SelectTrigger size="sm" aria-label={t("overview.statsRange")}>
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
          <Button variant="outline" size="sm" onClick={props.onRefresh}>
            <RefreshCw size={15} />
            {t("common.refresh")}
          </Button>
        </div>
      </Card>

      <section className="content-grid">
        <Card className="detail-panel overview-capability-panel">
          <div className="section-heading-row">
            <h2>{t("overview.capabilityStatus")}</h2>
          </div>
          <div className="overview-capability-grid">
            {capabilityCells.map((cell) => (
              <CapabilityStatusCell
                key={cell.to}
                icon={cell.icon}
                providerIcons={cell.providerIcons}
                label={cell.label}
                value={cell.value}
                meta={cell.meta}
                badgeLabel={cell.badgeLabel}
                badgeTone={cell.badgeTone}
                to={cell.to}
              />
            ))}
          </div>
        </Card>
      </section>

      <section className="content-grid overview-activity-grid">
        <Card className="list-panel overview-call-trend-panel">
          <ActivityHeading title={t("overview.callTrend")} />
          {!activity ? (
            pending
          ) : activity.total === 0 ? (
            <EmptyState
              title={t("overview.noCallTrendTitle")}
              description={t("overview.noCallTrendDescription")}
              icon={null}
              density="compact"
            />
          ) : (
            <CallTrendChart activity={activity} />
          )}
        </Card>
        <Card className="list-panel overview-recent-calls-panel">
          <ActivityHeading title={t("overview.recentCalls")} />
          {!activity ? (
            pending
          ) : activity.recentCalls.length === 0 ? (
            <EmptyState
              title={t("overview.noRecentCallsTitle")}
              description={t("overview.noRecentCallsDescription")}
              icon={null}
              density="compact"
            />
          ) : (
            <div className="overview-recent-call-list">
              {activity.recentCalls.map((call) => (
                <Link
                  key={call.service}
                  className="overview-recent-call-row"
                  to={`/runs?service=${encodeURIComponent(call.service)}`}
                >
                  <span className="overview-recent-call-provider">
                    {call.provider ? (
                      <ProviderIcon provider={call.provider} />
                    ) : (
                      <span className="overview-recent-call-fallback-icon" aria-hidden="true">
                        <Activity size={18} />
                      </span>
                    )}
                    <span className="overview-recent-call-copy">
                      <strong>{call.name}</strong>
                      <span>
                        {call.total === 1
                          ? t("overview.callCountOne", { count: call.total })
                          : t("overview.callCountMany", { count: call.total })}
                      </span>
                    </span>
                  </span>
                  <span className="overview-recent-call-count">{call.total}</span>
                  <span className="overview-recent-call-arrow" aria-hidden="true">
                    <ArrowRight size={18} />
                  </span>
                </Link>
              ))}
            </div>
          )}
        </Card>
      </section>
    </div>
  );
}

function ActivityHeading({ title }: { title: string }): ReactNode {
  const t = useTranslate();
  return (
    <div className="table-panel-heading">
      <h2>{title}</h2>
      <Button asChild variant="outline" size="sm">
        <Link to="/runs">
          {t("overview.viewRuns")}
          <ArrowUpRight size={15} />
        </Link>
      </Button>
    </div>
  );
}

function CapabilityStatusCell(props: CapabilityStatusCellProps): ReactNode {
  return (
    <Link className="overview-capability-cell" to={props.to}>
      <div className="overview-capability-cell-header">
        <CapabilityStatusIcon icon={props.icon} providers={props.providerIcons} />
        <span className={`overview-capability-badge ${props.badgeTone}`}>{props.badgeLabel}</span>
      </div>
      <div className="overview-capability-cell-body">
        <span className="overview-capability-label">{props.label}</span>
        <strong className="overview-capability-value">{props.value}</strong>
        <span className="overview-capability-meta">{props.meta}</span>
      </div>
    </Link>
  );
}

function CapabilityStatusIcon(props: { icon: LucideIcon; providers?: ProviderDefinition[] }): ReactNode {
  const Icon = props.icon;
  const providers = props.providers?.slice(0, capabilityProviderIconLimit) ?? [];

  if (providers.length === 0) {
    return (
      <span className="overview-capability-icon" aria-hidden="true">
        <Icon size={18} />
      </span>
    );
  }

  return (
    <span className="overview-capability-icon-shell" aria-hidden="true">
      <span className="overview-capability-icon overview-capability-static-icon">
        <Icon size={18} />
      </span>
      <span className="overview-capability-provider-icons">
        {providers.map((provider) => (
          <span key={provider.service} className="overview-capability-provider-icon">
            <ProviderIcon provider={provider} />
          </span>
        ))}
      </span>
    </span>
  );
}
