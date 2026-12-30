import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import {
  outlookProviderScopes,
  outlookReadScopes,
  outlookSendScopes,
  outlookSettingsReadScopes,
  outlookSettingsWriteScopes,
  outlookWriteScopes,
} from "./scopes.ts";

const service = "outlook";

interface OutlookActionSource {
  name: string;
  operationType: ActionDefinition["operationType"];
  description: string;
  requiredScopes: string[];
  providerPermissions: string[];
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
}

const rawObject = s.record(true, { description: "A generic JSON object returned by Microsoft Graph." });
const nonEmptyString = (description: string): JsonSchema => s.string({ minLength: 1, description });
const stringArray = (description: string): JsonSchema =>
  s.array(nonEmptyString("A string value."), { minItems: 1, description });
const recipient = s.anyOf(
  [
    nonEmptyString("Recipient email address."),
    s.object(
      {
        address: nonEmptyString("Recipient email address."),
        name: s.string({ description: "Recipient display name." }),
      },
      { required: ["address"], description: "Recipient object with optional display name." },
    ),
  ],
  { description: "Recipient email address or recipient object with display name." },
);
const recipientList = (description: string): JsonSchema => s.array(recipient, { description });
const bodyContentType = s.stringEnum(["text", "html"], {
  description: "Preferred Outlook body content type for the response.",
});
const importance = s.stringEnum(["low", "normal", "high"], { description: "Message importance." });
const attachmentId = nonEmptyString("Attachment ID returned by list_attachments.");
const messageId = nonEmptyString("Outlook message ID.");
const immutableId = s.boolean(
  "Return immutable message IDs that survive moves within the same mailbox. Repeat on every page or delta request.",
);
const mailFolderId = nonEmptyString("Outlook mail folder ID.");
const nextLink = s.url("Opaque pagination URL returned by a previous Outlook response.");
const deltaLink = s.url(
  "Opaque delta URL (deltaLink) returned by a previous delta round; starts the next round of changes for the same mail folder. Ignored when nextLink is set.",
);
const delta = s.boolean({
  description:
    "Track changes in a mail folder with a Microsoft Graph delta query instead of listing it; requires mailFolderId because Graph tracks message changes per folder. The first round returns every message, later rounds (started with deltaLink) return only additions, updates and removals (rows carrying @removed). Graph accepts top and select on delta queries but only filter on receivedDateTime (ge or gt) and orderby receivedDateTime desc.",
});
const outlookUser = s.looseObject(
  {
    id: nonEmptyString("Unique identifier for the current account."),
    displayName: s.string({ description: "Display name of the current account." }),
    mail: s.nullableString("Primary SMTP address for the current account."),
    userPrincipalName: s.string({ description: "User principal name for the current account." }),
  },
  { description: "Current Outlook account profile." },
);
const outlookMessage = s.looseObject(
  {
    id: nonEmptyString("Message ID."),
    subject: s.string({ description: "Message subject." }),
    bodyPreview: s.string({ description: "Preview snippet of the message body." }),
    importance: s.string({ description: "Message importance." }),
    isRead: s.boolean({ description: "Whether the message is marked as read." }),
    isDraft: s.boolean({ description: "Whether the message is a draft." }),
    webLink: s.string({ description: "Web URL for the message in Outlook." }),
    body: rawObject,
    sender: rawObject,
    from: rawObject,
    toRecipients: s.array(rawObject, { description: "Primary recipients." }),
    ccRecipients: s.array(rawObject, { description: "Cc recipients." }),
    bccRecipients: s.array(rawObject, { description: "Bcc recipients." }),
    replyTo: s.array(rawObject, { description: "Reply-to recipients." }),
    flag: rawObject,
  },
  { description: "Outlook message resource." },
);
const mailFolder = s.looseObject(
  {
    id: nonEmptyString("Mail folder ID."),
    displayName: nonEmptyString("Display name for the mail folder."),
    parentFolderId: s.string({ description: "Parent mail folder ID." }),
    childFolderCount: s.integer({ description: "Number of child folders." }),
    unreadItemCount: s.integer({ description: "Unread item count." }),
    totalItemCount: s.integer({ description: "Total item count." }),
    isHidden: s.boolean({ description: "Whether the folder is hidden." }),
  },
  { description: "Outlook mail folder resource." },
);
const mailboxSettings = s.looseObject(
  {
    automaticRepliesSetting: rawObject,
    timeZone: s.string({ description: "Preferred mailbox time zone." }),
    language: rawObject,
    workingHours: rawObject,
    userPurpose: rawObject,
    dateFormat: s.string({ description: "Preferred date format." }),
    timeFormat: s.string({ description: "Preferred time format." }),
    delegateMeetingMessageDeliveryOptions: s.string({ description: "Delegate meeting-message delivery behavior." }),
  },
  { description: "Mailbox settings for the current Outlook account." },
);
const success = s.object(
  {
    success: s.literal(true, { description: "Whether the Outlook operation completed successfully." }),
  },
  { required: ["success"], description: "Successful Outlook mutation acknowledgement." },
);

function input(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return s.actionInput(properties, required, "Outlook action input.");
}

const folderName = s.nonWhitespaceString("Folder display name.");
const folderSelect = stringArray("Mail folder fields to request from Microsoft Graph.");
const folderPage = {
  nextLink,
  includeHiddenFolders: s.boolean({ description: "Whether to include hidden mail folders." }),
  top: s.integer({ minimum: 1, maximum: 1000, description: "Maximum number of mail folders to return." }),
  select: folderSelect,
};
const flagTime = s.requiredObject("Microsoft Graph date and time in a named time zone.", {
  dateTime: nonEmptyString("Local date and time, for example 2026-09-16T10:00:00."),
  timeZone: nonEmptyString("Time zone name, for example UTC."),
});
const messageChanges = {
  isRead: s.boolean("Mark read (true) or unread (false)."),
  categories: s.array("Replace all category names. Use [] to clear them.", s.nonWhitespaceString("Category name.")),
  inferenceClassification: s.stringEnum("Focused Inbox classification.", ["focused", "other"]),
  flag: s.object(
    "Follow-up flag. A due date requires a start date.",
    {
      flagStatus: s.stringEnum("Follow-up status.", ["notFlagged", "flagged", "complete"]),
      startDateTime: flagTime,
      dueDateTime: flagTime,
      completedDateTime: flagTime,
    },
    { required: ["flagStatus"], dependentRequired: { dueDateTime: ["startDateTime"] } },
  ),
};
const destinationId = nonEmptyString(
  "Destination folder ID or well-known name, such as inbox, archive, or deleteditems.",
);
const messageIds = s.array("Distinct Outlook message IDs to process in order of input.", messageId, {
  minItems: 1,
  maxItems: 500,
  uniqueItems: true,
});

function messageUpdateInput(id: "messageId" | "messageIds") {
  return s.requireAnyProperty(
    input({ [id]: id === "messageId" ? messageId : messageIds, immutableId, ...messageChanges }, [id]),
    ["isRead", "categories", "flag", "inferenceClassification"],
  );
}

const batchOutput = s.requiredObject("Batch summary. Inspect individual outcomes before retrying any messages.", {
  total: s.nonNegativeInteger("Number of messages requested."),
  succeeded: s.nonNegativeInteger("Confirmed successes."),
  failed: s.nonNegativeInteger("Rejected or unattempted operations."),
  unknown: s.nonNegativeInteger("Operations without an unambiguous result."),
  results: s.array(
    "One outcome per input ID, in input order.",
    s.requiredObject("Message outcome.", {
      messageId,
      outcome: s.stringEnum("Operation outcome.", ["succeeded", "failed", "unknown"]),
      status: s.optional(s.integer("HTTP status when available.")),
      code: s.optional(s.string("Graph error code, BatchRejected, NotAttempted or UnknownBatchResult.")),
      retryAfterSeconds: s.optional(s.nonNegativeInteger("Suggested retry delay in seconds.")),
      newMessageId: s.optional(
        s.nonEmptyString("Resulting message ID after a move, archive or update requesting immutable IDs."),
      ),
      message: s.optional(outlookMessage),
    }),
  ),
});

const messageWriteFields = {
  subject: s.string({ description: "Subject line for the message." }),
  body: s.string({ description: "Body content for the message." }),
  isHtml: s.boolean({ description: "Whether the message body is already HTML content." }),
  toRecipients: recipientList("Primary recipients for the message."),
  ccRecipients: recipientList("Cc recipients for the message."),
  bccRecipients: recipientList("Bcc recipients for the message."),
  replyTo: recipientList("Reply-to recipients for the message."),
  importance,
  categories: stringArray("Categories for the message."),
};
const listMessagesOutput = s.object(
  {
    messages: s.array(outlookMessage, { description: "Messages returned by Outlook." }),
    nextLink: s.nullableString("Pagination URL for the next page, or null when there is no next page."),
    deltaLink: s.nullableString(
      "Delta URL for the next round of changes once a delta round is complete, or null (always null for plain listings).",
    ),
  },
  { required: ["messages", "nextLink", "deltaLink"], description: "Outlook message list response." },
);
const listFoldersOutput = s.object(
  {
    mailFolders: s.array(mailFolder, { description: "Mail folders returned by Outlook." }),
    nextLink: s.nullableString("Pagination URL for the next page, or null when there is no next page."),
  },
  { required: ["mailFolders", "nextLink"], description: "Outlook mail folder list response." },
);
const actions: OutlookActionSource[] = [
  action(
    "get_profile",
    "read",
    "Get the current Outlook account profile from Microsoft Graph so you can identify the connected mailbox.",
    outlookReadScopes,
    [outlookProviderScopes.userRead],
    input({}),
    outlookUser,
  ),
  action(
    "list_mail_folders",
    "read",
    "List the root-level Outlook mail folders for the connected mailbox, with optional hidden folders and field selection.",
    outlookReadScopes,
    [outlookProviderScopes.mailRead],
    input(folderPage),
    listFoldersOutput,
  ),
  action(
    "get_mail_folder",
    "read",
    "Get an Outlook mail folder by ID or well-known name, including item and child counts.",
    outlookReadScopes,
    [outlookProviderScopes.mailRead],
    input({ mailFolderId, select: folderSelect }, ["mailFolderId"]),
    mailFolder,
  ),
  action(
    "list_child_folders",
    "read",
    "List the immediate children of an Outlook mail folder. Pass the same parent mailFolderId on every page.",
    outlookReadScopes,
    [outlookProviderScopes.mailRead],
    input({ mailFolderId, ...folderPage }, ["mailFolderId"]),
    listFoldersOutput,
  ),
  action(
    "create_mail_folder",
    "write",
    "Create a root or child Outlook mail folder. Hidden status can only be set at creation.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input(
      {
        displayName: folderName,
        parentFolderId: s.nonWhitespaceString("Parent folder ID or well-known name. Omit for a root folder."),
        isHidden: s.boolean("Hide this folder from default folder listings."),
      },
      ["displayName"],
    ),
    mailFolder,
  ),
  action(
    "update_mail_folder",
    "write",
    "Rename an Outlook mail folder.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ mailFolderId, displayName: folderName }, ["mailFolderId", "displayName"]),
    mailFolder,
  ),
  action(
    "move_mail_folder",
    "write",
    "Move an Outlook folder and its contents underneath another folder in the same mailbox.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ mailFolderId, destinationId }, ["mailFolderId", "destinationId"]),
    mailFolder,
  ),
  action(
    "delete_mail_folder",
    "destructive",
    "Delete an Outlook mail folder, including its contents and subfolders, using standard Graph deletion.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ mailFolderId }, ["mailFolderId"]),
    success,
  ),
  action(
    "batch_get_messages",
    "read",
    "Get up to 20 Outlook messages by ID. Returns summary fields unless select requests other fields, such as body.",
    outlookReadScopes,
    [outlookProviderScopes.mailRead],
    input(
      {
        messageIds: s.array("Distinct Outlook message IDs.", messageId, {
          minItems: 1,
          maxItems: 20,
          uniqueItems: true,
        }),
        select: stringArray("Message fields to request from Graph; id is always included."),
        bodyContentType,
        immutableId,
      },
      ["messageIds"],
    ),
    batchOutput,
  ),
  action(
    "batch_move_messages",
    "write",
    "Move up to 500 Outlook messages to the same folder. Use newMessageId from each successful result.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ messageIds, destinationId, immutableId }, ["messageIds", "destinationId"]),
    batchOutput,
  ),
  action(
    "batch_archive_messages",
    "write",
    "Move up to 500 Outlook messages to the Archive folder in the same mailbox. Returns each resulting message ID.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ messageIds, immutableId }, ["messageIds"]),
    batchOutput,
  ),
  action(
    "batch_delete_messages",
    "destructive",
    "Use standard Graph deletion on up to 500 messages. To explicitly move to Deleted Items, use batch_move_messages with destinationId deleteditems.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ messageIds }, ["messageIds"]),
    batchOutput,
  ),
  action(
    "batch_update_messages",
    "write",
    "Apply the same read state, categories, follow-up flag or Focused Inbox classification to up to 500 messages.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    messageUpdateInput("messageIds"),
    batchOutput,
  ),
  action(
    "search_messages",
    "read",
    "Search Outlook by keyword or KQL (up to 1,000 matches sorted by sent time). Some Exchange search backends reject the immutableId preference or return regular IDs. Retry without it and use get_message with immutableId for stable IDs.",
    outlookReadScopes,
    [outlookProviderScopes.mailRead],
    s.requireExactlyOneProperty(
      input({
        query: s.nonWhitespaceString(
          "Search expression without outer quotes, for example from:alex@example.com AND subject:invoice.",
        ),
        mailFolderId,
        top: s.integer("Maximum messages per page.", { minimum: 1, maximum: 1000 }),
        select: stringArray("Message fields to request from Microsoft Graph."),
        bodyContentType,
        immutableId,
        nextLink,
      }),
      ["query", "nextLink"],
    ),
    listMessagesOutput,
  ),
  action(
    "update_message",
    "write",
    "Change an Outlook message's read state, categories, follow-up flag or Focused Inbox classification. Use update_draft to edit draft content.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    messageUpdateInput("messageId"),
    outlookMessage,
  ),
  action(
    "copy_message",
    "write",
    "Copy an Outlook message to a folder in the same mailbox. Returns the new message; the original is unchanged.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ messageId, destinationId, immutableId }, ["messageId", "destinationId"]),
    outlookMessage,
  ),
  action(
    "list_messages",
    "read",
    "List Outlook messages from the mailbox or from a specific mail folder, with support for OData filters, sorting, field selection, and pagination.",
    outlookReadScopes,
    [outlookProviderScopes.mailRead],
    input({
      mailFolderId,
      top: s.integer({ minimum: 1, maximum: 1000, description: "Maximum number of messages to return." }),
      filter: s.string({
        description:
          "OData filter expression for the messages query. When combined with orderby, include every orderby property first, in the same order. Example: receivedDateTime ge 2026-01-01T00:00:00Z and isRead eq false.",
      }),
      orderby: s.string({
        description:
          "OData orderby expression for the messages query. When combined with filter, every ordered property must appear first in the filter and in the same order. Example: receivedDateTime desc.",
      }),
      select: stringArray("Message fields to request from Microsoft Graph."),
      nextLink,
      delta,
      deltaLink,
      bodyContentType,
      immutableId,
    }),
    listMessagesOutput,
  ),
  action(
    "get_message",
    "read",
    "Get a single Outlook message by message ID, including message metadata and optional body formatting.",
    outlookReadScopes,
    [outlookProviderScopes.mailRead],
    input(
      {
        messageId,
        select: stringArray("Message fields to request from Microsoft Graph."),
        bodyContentType,
        immutableId,
      },
      ["messageId"],
    ),
    outlookMessage,
  ),
  action(
    "list_attachments",
    "read",
    "List attachment metadata for an Outlook message, including inline attachments. Pass id and name to download_attachment.",
    outlookReadScopes,
    [outlookProviderScopes.mailRead],
    input({ messageId, nextLink: s.url("Pagination URL returned for this message.") }, ["messageId"]),
    s.requiredObject("One page of attachment metadata.", {
      attachments: s.array(
        "Outlook attachments without file contents.",
        s.object("Attachment metadata.", {
          "id": attachmentId,
          "name": s.string("Attachment display name."),
          "@odata.type": s.optional(s.string("Graph attachment type. Reference attachments cannot be downloaded.")),
          "contentType": s.optional(s.nullableString("Attachment MIME type.")),
          "contentId": s.optional(
            s.nullableString("File attachment Content-ID to match a cid: reference in the HTML message body."),
          ),
          "size": s.optional(s.integer("Attachment size in bytes.")),
          "isInline": s.optional(s.boolean("Whether the attachment is embedded in the message.")),
          "lastModifiedDateTime": s.optional(s.string("When the attachment was last modified.")),
        }),
      ),
      nextLink: s.nullableString("Pagination URL, or null on the last page."),
    }),
  ),
  action(
    "download_attachment",
    "read",
    "Download a file or an Outlook item as MIME to transit storage. Reference attachments cannot be downloaded.",
    outlookReadScopes,
    [outlookProviderScopes.mailRead],
    input(
      {
        messageId,
        attachmentId,
        filename: nonEmptyString("Suggested filename from list_attachments. Defaults to outlook-attachment."),
      },
      ["messageId", "attachmentId"],
    ),
    s.requiredObject("Downloaded attachment.", {
      messageId,
      attachmentId,
      file: s.requiredObject("Transit file.", {
        fileId: s.nonEmptyString("Transit file ID."),
        name: s.string("Filename."),
        mimeType: s.string("Attachment content type."),
        sizeBytes: s.nonNegativeInteger("Size in bytes."),
        downloadUrl: s.string("Transit download URL."),
      }),
    }),
  ),
  action(
    "move_message",
    "write",
    "Move an Outlook message to another folder in the same mailbox. Use the returned message ID for subsequent operations because moving can change it.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input(
      {
        messageId,
        destinationId,
        immutableId,
      },
      ["messageId", "destinationId"],
    ),
    outlookMessage,
  ),
  action(
    "archive_message",
    "write",
    "Move an Outlook message to the mailbox's Archive folder. Use the returned message ID for subsequent operations. This does not move messages to an Exchange Online archive mailbox.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ messageId, immutableId }, ["messageId"]),
    outlookMessage,
  ),
  action(
    "delete_message",
    "destructive",
    "Delete an Outlook message using the standard mailbox deletion operation. To explicitly move a message to Deleted Items, use move_message with destinationId deleteditems.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ messageId }, ["messageId"]),
    success,
  ),
  action(
    "set_message_read",
    "write",
    "Mark an Outlook message as read or unread.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input(
      { messageId, immutableId, isRead: s.boolean({ description: "True to mark as read; false to mark as unread." }) },
      ["messageId", "isRead"],
    ),
    outlookMessage,
  ),
  action(
    "create_draft",
    "write",
    "Create a new Outlook draft message with subject, body, recipients, and other writable message properties.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input(messageWriteFields, ["subject", "body"]),
    outlookMessage,
  ),
  action(
    "update_draft",
    "write",
    "Update an existing Outlook draft message before sending.",
    outlookWriteScopes,
    [outlookProviderScopes.mailReadWrite],
    input({ messageId, ...messageWriteFields }, ["messageId"]),
    outlookMessage,
  ),
  action(
    "send_draft",
    "write",
    "Send an existing Outlook draft message by message ID.",
    outlookSendScopes,
    [outlookProviderScopes.mailSend],
    input({ messageId }, ["messageId"]),
    success,
  ),
  action(
    "send_email",
    "write",
    "Send a new Outlook email in a single operation, without creating a standalone draft first.",
    outlookSendScopes,
    [outlookProviderScopes.mailSend],
    input(
      {
        ...messageWriteFields,
        saveToSentItems: s.boolean({ description: "Whether to save the sent message in Sent Items." }),
      },
      ["subject", "body"],
    ),
    success,
  ),
  action(
    "reply_email",
    "write",
    "Reply to an existing Outlook message with either a comment or a replacement body, and optionally add more recipients to the reply.",
    outlookSendScopes,
    [outlookProviderScopes.mailSend],
    input(
      {
        messageId,
        comment: s.string({ description: "Comment to include with the reply." }),
        body: s.string({ description: "Reply body content." }),
        isHtml: s.boolean({ description: "Whether the reply body is already HTML content." }),
        toRecipients: recipientList("Additional primary recipients for the reply."),
        ccRecipients: recipientList("Additional Cc recipients for the reply."),
        bccRecipients: recipientList("Additional Bcc recipients for the reply."),
      },
      ["messageId"],
    ),
    success,
  ),
  action(
    "get_mailbox_settings",
    "read",
    "Get the current Outlook mailbox settings, including automatic replies, locale, time zone, and working hours.",
    outlookSettingsReadScopes,
    [outlookProviderScopes.mailboxSettingsReadWrite],
    input({}),
    mailboxSettings,
  ),
  action(
    "update_mailbox_settings",
    "write",
    "Update Outlook mailbox settings such as automatic replies, locale, time zone, working hours, and date or time formatting.",
    outlookSettingsWriteScopes,
    [outlookProviderScopes.mailboxSettingsReadWrite],
    input({
      automaticRepliesSetting: rawObject,
      dateFormat: s.string({ description: "Updated date format." }),
      delegateMeetingMessageDeliveryOptions: s.stringEnum(
        ["sendToDelegateAndInformationToPrincipal", "sendToDelegateAndPrincipal", "sendToDelegateOnly"],
        { description: "Updated delegate meeting-message delivery behavior." },
      ),
      language: rawObject,
      timeFormat: s.string({ description: "Updated time format." }),
      timeZone: s.string({ description: "Updated mailbox time zone." }),
      workingHours: rawObject,
    }),
    mailboxSettings,
  ),
];

export const outlookActions: ActionDefinition[] = actions.map((item) => defineProviderAction(service, item));

function action(
  name: string,
  operationType: ActionDefinition["operationType"],
  description: string,
  requiredScopes: string[],
  providerPermissions: string[],
  inputSchema: JsonSchema,
  outputSchema: JsonSchema,
): OutlookActionSource {
  return { name, operationType, description, requiredScopes, providerPermissions, inputSchema, outputSchema };
}
