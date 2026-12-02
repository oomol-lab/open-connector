import type { ApolloActionHandler } from "./runtime-common.ts";

import { looseArray, optionalNumber, optionalRawString, optionalRecord, optionalStringArray } from "../../core/cast.ts";
import { requiredResponseString } from "../provider-runtime.ts";
import { apolloListResult, apolloPathId, apolloRecordResult, requestApolloRecord } from "./runtime-common.ts";

export const apolloEmailHandlers: Record<string, ApolloActionHandler> = {
  async create_email_draft(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: "/api/v1/emailer_messages",
        method: "POST",
        body: {
          contact_id: input.contactId,
          subject: input.subject,
          body_html: input.bodyHtml,
          recipients: (input.recipients as Record<string, unknown>[] | undefined)?.map((r) => ({
            email: r.email,
            contact_id: r.contactId,
            recipient_type_cd: r.recipientTypeCd,
          })),
          in_response_to_emailer_message_id: input.inResponseToMessageId,
          emailer_template_id: input.emailerTemplateId,
          attachment_ids: input.attachmentIds,
          enable_tracking: input.enableTracking,
          outreach_task_id: input.outreachTaskId,
        },
      }),
      "emailer_message",
      "message",
    );
  },

  async send_email_now(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/emailer_messages/${apolloPathId(input.messageId, "messageId")}/send_now`,
        method: "POST",
        body: { surface: input.surface },
      }),
      "emailer_message",
      "message",
    );
  },

  async get_email_send_status(input, context) {
    const raw = await requestApolloRecord(context, {
      path: "/api/v1/emailer_messages/email_send_status",
      method: "POST",
      body: { id: input.messageId },
    });
    return {
      messageId: requiredResponseString(raw.id, "Apollo message ID"),
      status: requiredResponseString(raw.status, "Apollo delivery status"),
      raw,
    };
  },

  async get_email_content(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, {
        path: "/api/v1/emailer_messages/get_content",
        method: "POST",
        body: { ids: input.messageIds, body_format: input.bodyFormat },
      }),
      "emailer_messages",
      "messages",
    );
  },

  async get_email_activities(input, context) {
    const raw = await requestApolloRecord(context, {
      path: `/api/v1/emailer_messages/${apolloPathId(input.messageId, "messageId")}/activities`,
    });
    return {
      activities: looseArray(raw.activities),
      message: optionalRecord(raw.emailer_message),
      raw,
    };
  },

  async search_outreach_emails(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, {
        path: "/api/v1/emailer_messages/search",
        query: {
          "emailer_message_stats[]": optionalStringArray(input.messageStats),
          "emailer_message_reply_classes[]": optionalStringArray(input.replyClasses),
          "user_ids[]": optionalStringArray(input.userIds),
          "email_account_id_and_aliases": optionalRawString(input.emailAccountIdAndAliases),
          "emailer_campaign_ids[]": optionalStringArray(input.sequenceIds),
          "not_emailer_campaign_ids[]": optionalStringArray(input.excludedSequenceIds),
          "emailer_message_date_range_mode": optionalRawString(input.dateRangeMode),
          "emailer_message_date_range[min]": optionalRawString(input.dateMin),
          "emailer_message_date_range[max]": optionalRawString(input.dateMax),
          "not_sent_reason_cds[]": optionalStringArray(input.notSentReasonCds),
          "q_keywords": optionalRawString(input.keywords),
          "page": optionalNumber(input.page),
          "per_page": optionalNumber(input.perPage),
        },
      }),
      "emailer_messages",
      "messages",
    );
  },
};
