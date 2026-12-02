import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { apolloRaw, stringList } from "./schemas.ts";
const metricFields = {
  value: s.string("Built-in metric name or custom_metric_{id}. See Apollo's Metrics and Dimensions Reference."),
  smartDatetimeReference: s.string("Metric-specific date column, for example activity_datetime."),
  smartUserIdReference: s.string("Metric-specific user column, for example user_id."),
};
const dimension = s.object(
  "Report dimension.",
  {
    name: s.string("Dimension name, for example smart_user_id."),
    limit: s.integer("Maximum number of dimension values."),
  },
  { required: ["name"] },
);
export const apolloReportActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "query_analytics_report",
    description:
      "Query Apollo analytics metrics and dimensions. Metric names and smart reference columns must match https://docs.apollo.io/reference/sync-report-metrics. Uses the current workspace's reporting access. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Analytics report query.",
      {
        metrics: s.array(
          "Metrics to measure; an empty array returns no metric columns.",
          s.object(
            "Report metric.",
            { ...metricFields, displayName: s.string("Optional output column label.") },
            { required: ["value", "smartDatetimeReference", "smartUserIdReference"] },
          ),
        ),
        groupBy: s.array("Row dimension; empty for flat totals.", dimension, { maxItems: 1 }),
        pivotGroupBy: s.array("Column dimension for a pivot table.", dimension, { maxItems: 1 }),
        sorts: s.array(
          "Sort by metric value; Apollo applies only the first entry.",
          s.object(
            "Metric sort.",
            {
              asc: s.boolean("Sort ascending."),
              metric: s.object("Metric to sort by.", metricFields, { required: [] }),
            },
            { required: ["asc"] },
          ),
        ),
        filters: s.looseObject(
          "Apollo dimension-keyed filters. Keys retain official names, for example smart_user_id or smart_datetime_range.",
          {
            smart_user_id: stringList("User IDs; current means the authenticated user."),
            smart_subteam_id: stringList("Subteam IDs."),
            emailer_campaign_ids: stringList("Sequence IDs."),
            contact_stage_ids: stringList("Contact stage IDs."),
            account_stage_ids: stringList("Account stage IDs."),
            opportunity_stage_ids: stringList("Deal stage IDs."),
            email_account_ids: stringList("Sender mailbox IDs."),
            smart_datetime_range: s.requiredObject("Required for custom_range date windows.", {
              min: s.date("Inclusive start date."),
              max: s.date("Inclusive end date."),
            }),
          },
          { required: [] },
        ),
        groupByTotalsSelected: s.boolean("Include an aggregated totals row."),
        pivotGroupByTotalsSelected: s.boolean("Include an aggregated totals column."),
        dateRanges: s.array(
          "Report time window.",
          s.requiredObject("Date window.", {
            modality: s.stringEnum("Preset, or custom_range with filters.smart_datetime_range.", [
              "today",
              "yesterday",
              "current_week",
              "current_month",
              "current_quarter",
              "current_year",
              "last_7_days",
              "last_2_weeks",
              "last_30_days",
              "last_3_months",
              "last_6_months",
              "last_12_months",
              "last_4_quarters",
              "last_2_years",
              "previous_week",
              "previous_month",
              "previous_quarter",
              "previous_year",
              "all_time",
              "custom_range",
            ]),
          }),
          { minItems: 1, maxItems: 1 },
        ),
        skipGroupByValues: s.array(
          "Raw dimension keys to exclude from subsequent result sets.",
          s.string("Dimension key."),
          { maxItems: 500 },
        ),
        minRatioDenominator: s.integer("Minimum denominator for ratio metrics; defaults to 0."),
      },
      { required: ["metrics", "dateRanges"] },
    ),
    outputSchema: s.requiredObject("Analytics report result.", {
      report: s.unknown("Apollo report data, including buckets or totals."),
      raw: apolloRaw,
    }),
  }),
];
