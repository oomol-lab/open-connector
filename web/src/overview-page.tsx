import type { AppData, ProviderDefinition } from "./model";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useTranslate } from "@embra/i18n/react";
import { Activity, ArrowRight, ArrowUpRight, Cable, RefreshCw, TerminalSquare } from "lucide-react";
import { Link } from "react-router";
import { createOverviewSummary, sortProviders } from "./model";
import { CallTrendPanel } from "./overview-call-trend";
import { EmptyState, ProviderIcon } from "./shared-ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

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

type CapabilityStatusBadgeTone = "success" | "warning";

const capabilityProviderIconLimit = 4;
const recentCallLimit = 7;

export function OverviewPage(props: OverviewPageProps): ReactNode {
  const t = useTranslate();
  const summary = createOverviewSummary(props.data);
  const recentCalls = createRecentCalls(props.data);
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
      value: String(summary.failedRunCount),
      meta: props.data.runsNextCursor
        ? t("overview.recentFailuresWindow", { count: props.data.runs.length })
        : t("overview.recentFailuresMeta"),
      badgeLabel: summary.failedRunCount === 0 ? t("overview.ready") : t("overview.needsAttention"),
      badgeTone: summary.failedRunCount === 0 ? "success" : "warning",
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
        <Button variant="outline" size="sm" onClick={props.onRefresh}>
          <RefreshCw size={15} />
          {t("common.refresh")}
        </Button>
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
        <CallTrendPanel data={props.data} />

        <Card className="list-panel overview-recent-calls-panel">
          <div className="table-panel-heading">
            <h2>
              {props.data.runsNextCursor
                ? t("overview.recentCallsWindow", { count: props.data.runs.length })
                : t("overview.recentCalls")}
            </h2>
            <Button asChild variant="outline" size="sm">
              <Link to="/runs">
                {t("overview.viewRuns")}
                <ArrowUpRight size={15} />
              </Link>
            </Button>
          </div>
          {recentCalls.length === 0 ? (
            <EmptyState
              title={t("overview.noRecentCallsTitle")}
              description={t("overview.noRecentCallsDescription")}
              icon={null}
              density="compact"
            />
          ) : (
            <div className="overview-recent-call-list">
              {recentCalls.map((call) => (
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
                        {call.count === 1
                          ? t("overview.callCountOne", { count: call.count })
                          : t("overview.callCountMany", { count: call.count })}
                      </span>
                    </span>
                  </span>
                  <span className="overview-recent-call-count">{call.count}</span>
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

interface RecentCall {
  service: string;
  name: string;
  count: number;
  provider?: ProviderDefinition;
}

function createRecentCalls(data: AppData): RecentCall[] {
  const providers = new Map(data.providers.map((provider) => [provider.service, provider]));
  const calls = new Map<string, RecentCall>();

  for (const run of data.runs) {
    const service = run.service;
    const existing = calls.get(service);
    if (existing) {
      existing.count += 1;
      continue;
    }

    const provider = providers.get(service);
    calls.set(service, {
      service,
      name: provider?.displayName ?? service,
      count: 1,
      provider,
    });
  }

  return [...calls.values()].slice(0, recentCallLimit);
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
