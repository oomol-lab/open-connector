import type { ApolloActionHandler } from "./runtime-common.ts";

import { optionalRawString } from "../../core/cast.ts";
import { ProviderRequestError, requiredResponseString } from "../provider-runtime.ts";
import { apolloListResult, apolloPathId, requestApolloRecord } from "./runtime-common.ts";
export const apolloConversationHandlers: Record<string, ApolloActionHandler> = {
  async search_conversations(input, fetcher) {
    const f = input.input;
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/conversations/search",
        method: "POST",
        body: {
          page: f.page,
          num_fetch_result: f.numFetchResult,
          conversation_type: f.conversationType,
          account_id: f.accountId,
          contact_ids: f.contactIds,
          tag_ids: f.tagIds,
          tracker_ids: f.trackerIds,
          organization_ids: f.organizationIds,
          date_range: f.dateRange,
          scorecard_template_id: f.scorecardTemplateId,
          scorecard_max_rating: f.scorecardMaxRating,
          sort_by_field: f.sortByField,
          enforce_contact_boundary: f.enforceContactBoundary,
        },
      }),
      "conversations",
    );
  },
  async get_conversation(input, fetcher) {
    const raw = await requestApolloRecord(input, fetcher, {
      path: `/api/v1/conversations/${apolloPathId(input.input.conversationId, "conversationId")}`,
    });
    return { conversation: raw, raw };
  },
  async export_conversations(input, fetcher) {
    const f = input.input;
    if (Date.parse(f.startTime as string) >= Date.parse(f.endTime as string))
      throw new ProviderRequestError(400, "startTime must be earlier than endTime", undefined, "invalid_input");
    const raw = await requestApolloRecord(input, fetcher, {
      path: "/api/v1/conversations/export",
      method: "POST",
      body: { start_time: f.startTime, end_time: f.endTime, email: f.email },
    });
    return {
      exportId: requiredResponseString(raw.export_id, "Apollo export ID"),
      exportUrl: optionalRawString(raw.export_url),
      raw,
    };
  },
  async get_conversation_export(input, fetcher) {
    const raw = await requestApolloRecord(input, fetcher, {
      path: `/api/v1/conversations/export/${apolloPathId(input.input.exportId, "exportId")}`,
    });
    return {
      downloadUrl: requiredResponseString(raw.redirect_url, "Apollo export download URL"),
      raw,
    };
  },
};
