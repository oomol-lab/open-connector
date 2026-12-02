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
  async create_deal(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: "/api/v1/opportunities",
        method: "POST",
        body: { ...dealBody(input), account_id: input.accountId },
      }),
      "opportunity",
      "deal",
    );
  },

  async get_deal(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/opportunities/${apolloPathId(input.dealId, "dealId")}`,
      }),
      "opportunity",
      "deal",
    );
  },

  async update_deal(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/opportunities/${apolloPathId(input.dealId, "dealId")}`,
        method: "PATCH",
        body: dealBody(input),
      }),
      "opportunity",
      "deal",
    );
  },

  async list_deals(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, {
        path: "/api/v1/opportunities/search",
        query: {
          "q_opportunity_name": optionalRawString(input.name),
          "account_ids[]": optionalStringArray(input.accountIds),
          "opportunity_owner_ids[]": optionalStringArray(input.ownerIds),
          "opportunity_stage_ids[]": optionalStringArray(input.stageIds),
          "not_opportunity_stage_ids[]": optionalStringArray(input.excludedStageIds),
          "opportunity_pipeline_ids[]": optionalStringArray(input.pipelineIds),
          "opportunity_is_closed": optionalBoolean(input.isClosed),
          "opportunity_amount_range[min]": optionalNumber(input.amountMin),
          "opportunity_amount_range[max]": optionalNumber(input.amountMax),
          "opportunity_close_date_range[min]": optionalRawString(input.closeDateMin),
          "opportunity_close_date_range[max]": optionalRawString(input.closeDateMax),
          "opportunity_created_at_date_range[min]": optionalRawString(input.createdDateMin),
          "opportunity_created_at_date_range[max]": optionalRawString(input.createdDateMax),
          "opportunity_updated_at[min]": optionalRawString(input.updatedDateMin),
          "opportunity_updated_at[max]": optionalRawString(input.updatedDateMax),
          "sort_by_field": optionalRawString(input.sortByField),
          "sort_ascending": optionalBoolean(input.sortAscending),
          "page": optionalNumber(input.page),
          "per_page": optionalNumber(input.perPage),
        },
      }),
      "opportunities",
      "deals",
    );
  },

  async list_opportunity_stages(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, { path: "/api/v1/opportunity_stages" }),
      "opportunity_stages",
      "stages",
    );
  },
};
