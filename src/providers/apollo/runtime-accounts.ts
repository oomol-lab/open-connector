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
  async create_account(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/accounts",
        method: "POST",
        body: accountBody(input.input),
      }),
      "account",
    );
  },
  async get_account(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/accounts/${apolloPathId(input.input.accountId, "accountId")}`,
      }),
      "account",
    );
  },
  async update_account(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/accounts/${apolloPathId(input.input.accountId, "accountId")}`,
        method: "PATCH",
        body: accountBody(input.input),
      }),
      "account",
    );
  },
  async search_accounts(input, fetcher) {
    const f = input.input;
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/accounts/search",
        method: "POST",
        body: {
          q_organization_name: f.organizationName,
          account_stage_ids: f.accountStageIds,
          account_label_ids: f.accountLabelIds,
          sort_by_field: f.sortByField,
          sort_ascending: f.sortAscending,
          page: f.page,
          per_page: f.perPage,
        },
      }),
      "accounts",
    );
  },
  async bulk_create_accounts(input, fetcher) {
    const f = input.input;
    const accounts = (f.accounts as Record<string, unknown>[]).map((a) => ({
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
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/accounts/bulk_create",
        method: "POST",
        body: { accounts, append_label_names: f.appendLabelNames, run_dedupe: f.runDedupe },
      }),
    };
  },
  async bulk_update_account_stage(input, fetcher) {
    const f = input.input;
    const attributes = f.accountAttributes as Record<string, unknown>[] | undefined;
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/accounts/bulk_update",
        method: "POST",
        body: {
          account_ids: f.accountIds,
          account_attributes: attributes?.map((a) => ({
            id: a.id,
            name: a.name,
            owner_id: a.ownerId,
            account_stage_id: a.accountStageId,
            typed_custom_fields: a.typedCustomFields,
          })),
          name: f.name,
          owner_id: f.ownerId,
          account_stage_id: f.accountStageId,
          async: f.async,
        },
      }),
    };
  },
  async update_account_ownership(input, fetcher) {
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/accounts/update_owners",
        method: "POST",
        query: {
          "account_ids[]": optionalStringArray(input.input.accountIds),
          "owner_id": optionalRawString(input.input.ownerId),
        },
      }),
    };
  },
  async list_account_stages(input, fetcher) {
    return apolloListResult(
      await requestApolloRecord(input, fetcher, { path: "/api/v1/account_stages" }),
      "account_stages",
      "accountStages",
    );
  },
};
