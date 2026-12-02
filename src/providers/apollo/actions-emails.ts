import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { apolloRaw, apolloRecord, idList, listOutput, pageFields, recordOutput, stringList } from "./schemas.ts";
const messageId = s.nonEmptyString("Apollo email message ID.");
export const apolloEmailActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "create_email_draft",
    description:
      "Create an unsent Apollo email draft for a contact or reply to an existing message. Does not send the email. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Email draft.",
      {
        contactId: s.nonEmptyString("Recipient contact ID; optional when replying to a message."),
        subject: s.string("Email subject."),
        bodyHtml: s.string("Email HTML body; Apollo sanitizes it."),
        recipients: s.array(
          "To, CC and BCC recipients.",
          s.object(
            "Email recipient.",
            {
              email: s.email("Recipient email."),
              contactId: s.string("Associated contact ID."),
              recipientTypeCd: s.stringEnum("Recipient type.", ["to", "cc", "bcc"]),
            },
            { required: [] },
          ),
        ),
        inResponseToMessageId: s.nonEmptyString("Parent email message ID; Apollo infers the contact."),
        emailerTemplateId: s.string("Email template ID."),
        attachmentIds: stringList("Existing Apollo attachment IDs."),
        enableTracking: s.boolean("Enable open and click tracking when allowed by the workspace."),
        outreachTaskId: s.string("Outreach task ID. Apollo may reuse its existing draft."),
      },
      {
        required: [],
        anyOf: [{ required: ["contactId"] }, { required: ["inResponseToMessageId"] }],
      },
    ),
    outputSchema: recordOutput("message"),
  }),
  defineProviderAction("apollo", {
    name: "send_email_now",
    asyncLifecycle: { startActionId: "apollo.send_email_now", statusActionId: "apollo.get_email_send_status" },
    description:
      "Queue a draft, scheduled or failed email for immediate sending from the authorized user's mailbox. Success means queued, not delivered. Use get_email_send_status; do not retry blindly after timeouts. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Email to send.",
      { messageId, surface: s.string("Apollo surface attributed to the send request.") },
      { required: ["messageId"] },
    ),
    outputSchema: recordOutput("message"),
  }),
  defineProviderAction("apollo", {
    name: "get_email_send_status",
    asyncLifecycle: { startActionId: "apollo.send_email_now", statusActionId: "apollo.get_email_send_status" },
    description: "Check asynchronous email sending status. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Email status lookup.", { messageId }),
    outputSchema: s.requiredObject("Email delivery status.", {
      messageId,
      status: s.string("Apollo delivery status; completed means delivered and failed means sending failed."),
      raw: apolloRaw,
    }),
  }),
  defineProviderAction("apollo", {
    name: "get_email_content",
    description: "Get the contents of up to 10 Apollo emails. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Email content lookup.",
      {
        messageIds: idList("Email message IDs.", 10),
        bodyFormat: s.stringEnum("Requested body format.", ["plain", "html"]),
      },
      { required: ["messageIds"] },
    ),
    outputSchema: listOutput("messages"),
  }),
  defineProviderAction("apollo", {
    name: "get_email_activities",
    description: "Retrieve content and open/click activity for an Apollo outreach email. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Email activity lookup.", { messageId }),
    outputSchema: s.requiredObject("Email content and engagement activity.", {
      activities: s.array("Email engagement events.", apolloRecord),
      message: s.optional(apolloRecord),
      raw: apolloRaw,
    }),
  }),
  defineProviderAction("apollo", {
    name: "search_outreach_emails",
    description:
      "Search Apollo outreach emails by status, reply sentiment, sequence and dates. Returns one page with pagination metadata. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Outreach email filters.",
      {
        messageStats: stringList("Delivery and engagement statuses, such as delivered, opened or bounced."),
        replyClasses: stringList("Reply sentiment classes, such as willing_to_meet or not_interested."),
        userIds: idList("Sending user IDs."),
        emailAccountIdAndAliases: s.string("Apollo mailbox and aliases filter."),
        sequenceIds: idList("Included sequences."),
        excludedSequenceIds: idList("Excluded sequences."),
        dateRangeMode: s.stringEnum("Which email date to filter.", ["due_at", "completed_at"]),
        dateMin: s.date("Earliest email date."),
        dateMax: s.date("Latest email date."),
        notSentReasonCds: stringList("Apollo reasons for not sending an email."),
        keywords: s.string("Keywords matching email content."),
        ...pageFields,
      },
      { required: [] },
    ),
    outputSchema: listOutput("messages"),
  }),
];
