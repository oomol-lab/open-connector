import type { ApolloActionHandler } from "./runtime-common.ts";

import { optionalRawString, optionalStringArray } from "../../core/cast.ts";
import { apolloListResult, apolloPathId, apolloRecordResult, requestApolloRecord } from "./runtime-common.ts";

function accountBody(f: Record<string, unknown>): Record<string, unknown> {
  return {
    name: f.name,
    domain: f.domain,
    owner_id: f.ownerId,
    account_stage_id: f.accountStageId,
    phone: f.phone,
    raw_address: f.rawAddress,
    typed_custom_fields: f.typedCustomFields,
  };
}

export const apolloAccountHandlers: Record<string, ApolloActionHandler> = {
  async create_account(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: "/api/v1/accounts",
        method: "POST",
        body: accountBody(input),
      }),
      "account",
    );
  },

  async get_account(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/accounts/${apolloPathId(input.accountId, "accountId")}`,
      }),
      "account",
    );
  },

  async update_account(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/accounts/${apolloPathId(input.accountId, "accountId")}`,
        method: "PATCH",
        body: accountBody(input),
      }),
      "account",
    );
  },

  async search_accounts(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, {
        path: "/api/v1/accounts/search",
        method: "POST",
        body: {
          q_organization_name: input.organizationName,
          account_stage_ids: input.accountStageIds,
          account_label_ids: input.accountLabelIds,
          sort_by_field: input.sortByField,
          sort_ascending: input.sortAscending,
          page: input.page,
          per_page: input.perPage,
        },
      }),
      "accounts",
    );
  },

  async bulk_create_accounts(input, context) {
    const accounts = (input.accounts as Record<string, unknown>[]).map((a) => ({
      ...accountBody(a),
      phone_status_cd: a.phoneStatusCd,
      linkedin_url: a.linkedinUrl,
      facebook_url: a.facebookUrl,
      twitter_url: a.twitterUrl,
      salesforce_id: a.salesforceId,
      hubspot_id: a.hubspotId,
      merged_crm_ids: a.mergedCrmIds,
      organization_id: a.organizationId,
      parent_account_id: a.parentAccountId,
    }));
    return {
      raw: await requestApolloRecord(context, {
        path: "/api/v1/accounts/bulk_create",
        method: "POST",
        body: { accounts, append_label_names: input.appendLabelNames, run_dedupe: input.runDedupe },
      }),
    };
  },

  async bulk_update_account_stage(input, context) {
    const attributes = input.accountAttributes as Record<string, unknown>[] | undefined;
    return {
      raw: await requestApolloRecord(context, {
        path: "/api/v1/accounts/bulk_update",
        method: "POST",
        body: {
          account_ids: input.accountIds,
          account_attributes: attributes?.map((a) => ({
            id: a.id,
            name: a.name,
            owner_id: a.ownerId,
            account_stage_id: a.accountStageId,
            typed_custom_fields: a.typedCustomFields,
          })),
          name: input.name,
          owner_id: input.ownerId,
          account_stage_id: input.accountStageId,
          async: input.async,
        },
      }),
    };
  },

  async update_account_ownership(input, context) {
    return {
      raw: await requestApolloRecord(context, {
        path: "/api/v1/accounts/update_owners",
        method: "POST",
        query: {
          "account_ids[]": optionalStringArray(input.accountIds),
          "owner_id": optionalRawString(input.ownerId),
        },
      }),
    };
  },

  async list_account_stages(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, { path: "/api/v1/account_stages" }),
      "account_stages",
      "accountStages",
    );
  },
};
