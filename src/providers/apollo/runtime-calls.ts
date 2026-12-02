import type { ApolloActionHandler } from "./runtime-common.ts";

import { optionalBoolean, optionalNumber, optionalRawString, optionalStringArray } from "../../core/cast.ts";
import { apolloListResult, apolloPathId, requestApolloRecord } from "./runtime-common.ts";

function callQuery(f: Record<string, unknown>) {
  return {
    "logged": optionalBoolean(f.logged),
    "user_id[]": optionalStringArray(f.userIds),
    "contact_id": optionalRawString(f.contactId),
    "account_id": optionalRawString(f.accountId),
    "to_number": optionalRawString(f.toNumber),
    "from_number": optionalRawString(f.fromNumber),
    "status": optionalRawString(f.status),
    "start_time": optionalRawString(f.startTime),
    "end_time": optionalRawString(f.endTime),
    "duration": optionalNumber(f.duration),
    "phone_call_purpose_id": optionalRawString(f.phoneCallPurposeId),
    "phone_call_outcome_id": optionalRawString(f.phoneCallOutcomeId),
    "note": optionalRawString(f.note),
  };
}

export const apolloCallHandlers: Record<string, ApolloActionHandler> = {
  async create_call_record(input, context) {
    return {
      raw: await requestApolloRecord(context, {
        path: "/api/v1/phone_calls",
        method: "POST",
        query: callQuery(input),
      }),
    };
  },

  async update_call_record(input, context) {
    return {
      raw: await requestApolloRecord(context, {
        path: `/api/v1/phone_calls/${apolloPathId(input.callId, "callId")}`,
        method: "PUT",
        query: callQuery(input),
      }),
    };
  },

  async search_calls(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, {
        path: "/api/v1/phone_calls/search",
        query: {
          "date_range[min]": optionalRawString(input.dateMin),
          "date_range[max]": optionalRawString(input.dateMax),
          "duration[min]": optionalNumber(input.durationMin),
          "duration[max]": optionalNumber(input.durationMax),
          "inbound": optionalRawString(input.inbound),
          "user_ids[]": optionalStringArray(input.userIds),
          "contact_label_ids[]": optionalStringArray(input.contactLabelIds),
          "phone_call_purpose_ids[]": optionalStringArray(input.phoneCallPurposeIds),
          "phone_call_outcome_ids[]": optionalStringArray(input.phoneCallOutcomeIds),
          "q_keywords": optionalRawString(input.keywords),
          "page": optionalNumber(input.page),
          "per_page": optionalNumber(input.perPage),
        },
      }),
      "phone_calls",
      "calls",
    );
  },
};
