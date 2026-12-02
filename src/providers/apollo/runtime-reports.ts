import type { ApolloActionHandler } from "./runtime-common.ts";

import { optionalRecord } from "../../core/cast.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { requestApolloRecord } from "./runtime-common.ts";

function metricBody(f: Record<string, unknown>) {
  return {
    value: f.value,
    smart_datetime_reference: f.smartDatetimeReference,
    smart_user_id_reference: f.smartUserIdReference,
    display_name: f.displayName,
  };
}

export const apolloReportHandlers: Record<string, ApolloActionHandler> = {
  async query_analytics_report(input, context) {
    const ranges = input.dateRanges as Record<string, unknown>[];
    if (ranges.some((r) => r.modality === "custom_range") && !optionalRecord(input.filters)?.smart_datetime_range)
      throw new ProviderRequestError(
        400,
        "custom_range requires filters.smart_datetime_range",
        undefined,
        "invalid_input",
      );
    const raw = await requestApolloRecord(context, {
      path: "/api/v1/reports/sync_report",
      method: "POST",
      body: {
        metrics: (input.metrics as Record<string, unknown>[]).map(metricBody),
        group_by: input.groupBy ?? [],
        pivot_group_by: input.pivotGroupBy,
        sorts:
          (input.sorts as Record<string, unknown>[] | undefined)?.map((sort) => ({
            asc: sort.asc,
            metric: sort.metric ? metricBody(sort.metric as Record<string, unknown>) : undefined,
          })) ?? [],
        filters: input.filters ?? {},
        group_by_totals_selected: input.groupByTotalsSelected ?? false,
        pivot_group_by_totals_selected: input.pivotGroupByTotalsSelected ?? false,
        date_ranges: ranges,
        skip_group_by_values: input.skipGroupByValues,
        min_ratio_denominator: input.minRatioDenominator,
      },
    });
    return { report: raw.response, raw };
  },
};
