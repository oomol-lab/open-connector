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
  async create_call_record(input, fetcher) {
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/phone_calls",
        method: "POST",
        query: callQuery(input.input),
      }),
    };
  },
  async update_call_record(input, fetcher) {
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: `/api/v1/phone_calls/${apolloPathId(input.input.callId, "callId")}`,
        method: "PUT",
        query: callQuery(input.input),
      }),
    };
  },
  async search_calls(input, fetcher) {
    const f = input.input;
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/phone_calls/search",
        query: {
          "date_range[min]": optionalRawString(f.dateMin),
          "date_range[max]": optionalRawString(f.dateMax),
          "duration[min]": optionalNumber(f.durationMin),
          "duration[max]": optionalNumber(f.durationMax),
          "inbound": optionalRawString(f.inbound),
          "user_ids[]": optionalStringArray(f.userIds),
          "contact_label_ids[]": optionalStringArray(f.contactLabelIds),
          "phone_call_purpose_ids[]": optionalStringArray(f.phoneCallPurposeIds),
          "phone_call_outcome_ids[]": optionalStringArray(f.phoneCallOutcomeIds),
          "q_keywords": optionalRawString(f.keywords),
          "page": optionalNumber(f.page),
          "per_page": optionalNumber(f.perPage),
        },
      }),
      "phone_calls",
      "calls",
    );
  },
};
