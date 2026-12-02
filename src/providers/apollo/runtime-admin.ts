import type { ApolloActionHandler } from "./runtime-common.ts";

import {
  looseArray,
  optionalBoolean,
  optionalNumber,
  optionalRawString,
  optionalRecord,
  optionalStringArray,
  recordOrEmpty,
} from "../../core/cast.ts";
import { ProviderRequestError, requiredResponseRecord } from "../provider-runtime.ts";
import { requestApolloJson } from "./request.ts";
import { apolloListResult, apolloPathId, apolloRecordResult, requestApolloRecord } from "./runtime-common.ts";
export const apolloAdminHandlers: Record<string, ApolloActionHandler> = {
  async get_current_user_profile(input, fetcher) {
    const raw = await requestApolloRecord(input, fetcher, {
      path: "/api/v1/users/api_profile",
      query: { include_credit_usage: optionalBoolean(input.input.includeCreditUsage) },
    });
    return { user: raw, raw };
  },
  async list_users(input, fetcher) {
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/users/search",
        query: {
          page: optionalNumber(input.input.page),
          per_page: optionalNumber(input.input.perPage),
        },
      }),
      "users",
    );
  },
  async get_user(input, fetcher) {
    const seen = new Set<string>();
    for (let page = 1; ; page++) {
      const raw = await requestApolloRecord(input, fetcher, {
        path: "/api/v1/users/search",
        query: { page, per_page: 100 },
      });
      const users = looseArray(raw.users);
      const user = users.find((u) => optionalRecord(u)?.id === input.input.userId);
      if (user) return { user, raw: { user } };
      const pages = Number(recordOrEmpty(raw.pagination).total_pages);
      if (users.length === 0 || (Number.isFinite(pages) && page >= pages)) break;
      const firstId = optionalRawString(optionalRecord(users[0])?.id);
      if (!firstId || seen.has(firstId))
        throw new ProviderRequestError(502, "Apollo user pagination did not advance", undefined, "provider_error");
      seen.add(firstId);
    }
    throw new ProviderRequestError(404, "Apollo workspace user not found", undefined, "provider_error");
  },
  async list_fields(input, fetcher) {
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/fields",
        query: { source: optionalRawString(input.input.source) },
      }),
      "fields",
    );
  },
  async get_typed_custom_fields(input, fetcher) {
    return apolloListResult(
      await requestApolloRecord(input, fetcher, { path: "/api/v1/typed_custom_fields" }),
      "typed_custom_fields",
      "customFields",
    );
  },
  async create_custom_field(input, fetcher) {
    const f = input.input;
    const meta = optionalRecord(f.meta);
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/fields",
        method: "POST",
        body: {
          label: f.label,
          modality: f.modality,
          type: f.type,
          meta: meta ? { max_length: meta.maxLength } : undefined,
        },
      }),
    };
  },
  async get_labels(input, fetcher) {
    const labels = await requestApolloJson({
      apiKey: input.apiKey,
      signal: input.signal,
      fetcher,
      path: "/api/v1/labels",
    });
    if (!Array.isArray(labels))
      throw new ProviderRequestError(502, "Apollo labels response must be an array", undefined, "provider_error");
    return { labels };
  },
  async update_list(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/labels/${apolloPathId(input.input.listId, "listId")}`,
        method: "PATCH",
        body: { name: input.input.name, book_of_business: input.input.bookOfBusiness },
      }),
      "label",
    );
  },
  async list_notes(input, fetcher) {
    const f = input.input;
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/notes",
        query: {
          contact_id: optionalRawString(f.contactId),
          account_id: optionalRawString(f.accountId),
          opportunity_id: optionalRawString(f.opportunityId),
          calendar_event_id: optionalRawString(f.calendarEventId),
          conversation_id: optionalRawString(f.conversationId),
          conversation_ids: optionalStringArray(f.conversationIds),
          contact_ids: optionalStringArray(f.contactIds),
          start_date: optionalRawString(f.startDate),
          sort_by_field: optionalRawString(f.sortByField),
          sort_direction: optionalRawString(f.sortDirection),
          skip: optionalNumber(f.skip),
          limit: optionalNumber(f.limit),
        },
      }),
      "notes",
    );
  },
  async get_credit_usage_stats(input, fetcher) {
    const raw = await requestApolloRecord(input, fetcher, {
      path: "/api/v1/usage_stats/credit_usage_stats",
      method: "POST",
    });
    return { usage: requiredResponseRecord(raw.credit_usage_stats, "Apollo credit usage"), raw };
  },
  async check_api_key_status(input, fetcher) {
    const raw = await requestApolloRecord(input, fetcher, { path: "/api/v1/auth/health" });
    return { healthy: raw.healthy === true, authenticated: raw.is_logged_in === true, raw };
  },
};
