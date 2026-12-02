import type { ApolloActionHandler } from "./runtime-common.ts";

import { looseArray, optionalNumber, optionalRawString, optionalRecord, optionalStringArray } from "../../core/cast.ts";
import { requiredResponseString } from "../provider-runtime.ts";
import { apolloListResult, apolloPathId, apolloRecordResult, requestApolloRecord } from "./runtime-common.ts";
export const apolloEmailHandlers: Record<string, ApolloActionHandler> = {
  async create_email_draft(input, fetcher) {
    const f = input.input;
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/emailer_messages",
        method: "POST",
        body: {
          contact_id: f.contactId,
          subject: f.subject,
          body_html: f.bodyHtml,
          recipients: (f.recipients as Record<string, unknown>[] | undefined)?.map((r) => ({
            email: r.email,
            contact_id: r.contactId,
            recipient_type_cd: r.recipientTypeCd,
          })),
          in_response_to_emailer_message_id: f.inResponseToMessageId,
          emailer_template_id: f.emailerTemplateId,
          attachment_ids: f.attachmentIds,
          enable_tracking: f.enableTracking,
          outreach_task_id: f.outreachTaskId,
        },
      }),
      "emailer_message",
      "message",
    );
  },
  async send_email_now(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/emailer_messages/${apolloPathId(input.input.messageId, "messageId")}/send_now`,
        method: "POST",
        body: { surface: input.input.surface },
      }),
      "emailer_message",
      "message",
    );
  },
  async get_email_send_status(input, fetcher) {
    const raw = await requestApolloRecord(input, fetcher, {
      path: "/api/v1/emailer_messages/email_send_status",
      method: "POST",
      body: { id: input.input.messageId },
    });
    return {
      messageId: requiredResponseString(raw.id, "Apollo message ID"),
      status: requiredResponseString(raw.status, "Apollo delivery status"),
      raw,
    };
  },
  async get_email_content(input, fetcher) {
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/emailer_messages/get_content",
        method: "POST",
        body: { ids: input.input.messageIds, body_format: input.input.bodyFormat },
      }),
      "emailer_messages",
      "messages",
    );
  },
  async get_email_activities(input, fetcher) {
    const raw = await requestApolloRecord(input, fetcher, {
      path: `/api/v1/emailer_messages/${apolloPathId(input.input.messageId, "messageId")}/activities`,
    });
    return {
      activities: looseArray(raw.activities),
      message: optionalRecord(raw.emailer_message),
      raw,
    };
  },
  async search_outreach_emails(input, fetcher) {
    const f = input.input;
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/emailer_messages/search",
        query: {
          "emailer_message_stats[]": optionalStringArray(f.messageStats),
          "emailer_message_reply_classes[]": optionalStringArray(f.replyClasses),
          "user_ids[]": optionalStringArray(f.userIds),
          "email_account_id_and_aliases": optionalRawString(f.emailAccountIdAndAliases),
          "emailer_campaign_ids[]": optionalStringArray(f.sequenceIds),
          "not_emailer_campaign_ids[]": optionalStringArray(f.excludedSequenceIds),
          "emailer_message_date_range_mode": optionalRawString(f.dateRangeMode),
          "emailer_message_date_range[min]": optionalRawString(f.dateMin),
          "emailer_message_date_range[max]": optionalRawString(f.dateMax),
          "not_sent_reason_cds[]": optionalStringArray(f.notSentReasonCds),
          "q_keywords": optionalRawString(f.keywords),
          "page": optionalNumber(f.page),
          "per_page": optionalNumber(f.perPage),
        },
      }),
      "emailer_messages",
      "messages",
    );
  },
};
