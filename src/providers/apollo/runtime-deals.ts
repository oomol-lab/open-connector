import type { ApolloActionHandler } from "./runtime-common.ts";

import { optionalBoolean, optionalNumber, optionalRawString, optionalStringArray } from "../../core/cast.ts";
import { apolloListResult, apolloPathId, apolloRecordResult, requestApolloRecord } from "./runtime-common.ts";
function dealBody(f: Record<string, unknown>) {
  return {
    name: f.name,
    owner_id: f.ownerId,
    amount: f.amount === undefined ? undefined : String(f.amount),
    opportunity_stage_id: f.opportunityStageId,
    closed_date: f.closedDate,
    typed_custom_fields: f.typedCustomFields,
  };
}
export const apolloDealHandlers: Record<string, ApolloActionHandler> = {
  async create_deal(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/opportunities",
        method: "POST",
        body: { ...dealBody(input.input), account_id: input.input.accountId },
      }),
      "opportunity",
      "deal",
    );
  },
  async get_deal(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/opportunities/${apolloPathId(input.input.dealId, "dealId")}`,
      }),
      "opportunity",
      "deal",
    );
  },
  async update_deal(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/opportunities/${apolloPathId(input.input.dealId, "dealId")}`,
        method: "PATCH",
        body: dealBody(input.input),
      }),
      "opportunity",
      "deal",
    );
  },
  async list_deals(input, fetcher) {
    const f = input.input;
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/opportunities/search",
        query: {
          "q_opportunity_name": optionalRawString(f.name),
          "account_ids[]": optionalStringArray(f.accountIds),
          "opportunity_owner_ids[]": optionalStringArray(f.ownerIds),
          "opportunity_stage_ids[]": optionalStringArray(f.stageIds),
          "not_opportunity_stage_ids[]": optionalStringArray(f.excludedStageIds),
          "opportunity_pipeline_ids[]": optionalStringArray(f.pipelineIds),
          "opportunity_is_closed": optionalBoolean(f.isClosed),
          "opportunity_amount_range[min]": optionalNumber(f.amountMin),
          "opportunity_amount_range[max]": optionalNumber(f.amountMax),
          "opportunity_close_date_range[min]": optionalRawString(f.closeDateMin),
          "opportunity_close_date_range[max]": optionalRawString(f.closeDateMax),
          "opportunity_created_at_date_range[min]": optionalRawString(f.createdDateMin),
          "opportunity_created_at_date_range[max]": optionalRawString(f.createdDateMax),
          "opportunity_updated_at[min]": optionalRawString(f.updatedDateMin),
          "opportunity_updated_at[max]": optionalRawString(f.updatedDateMax),
          "sort_by_field": optionalRawString(f.sortByField),
          "sort_ascending": optionalBoolean(f.sortAscending),
          "page": optionalNumber(f.page),
          "per_page": optionalNumber(f.perPage),
        },
      }),
      "opportunities",
      "deals",
    );
  },
  async list_opportunity_stages(input, fetcher) {
    return apolloListResult(
      await requestApolloRecord(input, fetcher, { path: "/api/v1/opportunity_stages" }),
      "opportunity_stages",
      "stages",
    );
  },
};
