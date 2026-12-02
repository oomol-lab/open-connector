import type { ApolloActionHandler } from "./runtime-common.ts";

import { optionalRawString } from "../../core/cast.ts";
import { ProviderRequestError, requiredResponseString } from "../provider-runtime.ts";
import { apolloListResult, apolloPathId, requestApolloRecord } from "./runtime-common.ts";

export const apolloConversationHandlers: Record<string, ApolloActionHandler> = {
  async search_conversations(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, {
        path: "/api/v1/conversations/search",
        method: "POST",
        body: {
          page: input.page,
          num_fetch_result: input.numFetchResult,
          conversation_type: input.conversationType,
          account_id: input.accountId,
          contact_ids: input.contactIds,
          tag_ids: input.tagIds,
          tracker_ids: input.trackerIds,
          organization_ids: input.organizationIds,
          date_range: input.dateRange,
          scorecard_template_id: input.scorecardTemplateId,
          scorecard_max_rating: input.scorecardMaxRating,
          sort_by_field: input.sortByField,
          enforce_contact_boundary: input.enforceContactBoundary,
        },
      }),
      "conversations",
    );
  },

  async get_conversation(input, context) {
    const raw = await requestApolloRecord(context, {
      path: `/api/v1/conversations/${apolloPathId(input.conversationId, "conversationId")}`,
    });
    return { conversation: raw, raw };
  },

  async export_conversations(input, context) {
    if (Date.parse(input.startTime as string) >= Date.parse(input.endTime as string))
      throw new ProviderRequestError(400, "startTime must be earlier than endTime", undefined, "invalid_input");
    const raw = await requestApolloRecord(context, {
      path: "/api/v1/conversations/export",
      method: "POST",
      body: { start_time: input.startTime, end_time: input.endTime, email: input.email },
    });
    return {
      exportId: requiredResponseString(raw.export_id, "Apollo export ID"),
      exportUrl: optionalRawString(raw.export_url),
      raw,
    };
  },

  async get_conversation_export(input, context) {
    const raw = await requestApolloRecord(context, {
      path: `/api/v1/conversations/export/${apolloPathId(input.exportId, "exportId")}`,
    });
    return {
      downloadUrl: requiredResponseString(raw.redirect_url, "Apollo export download URL"),
      raw,
    };
  },
};
