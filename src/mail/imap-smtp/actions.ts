import type { ProviderActionDefinition } from "../../core/provider-definition.ts";
import type { JsonSchema } from "../../core/types.ts";
import type { ProviderActionName } from "../../providers/provider-executors.ts";
import type { MailService } from "./config.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { maxImapUid, maxMailBatchSize } from "./config.ts";

export type MailActionName = ProviderActionName<MailService>;

export function createMailActions<const TService extends string>(
  service: TService,
  displayName: string,
): readonly ProviderActionDefinition<MailActionName>[] {
  const mailText = (text: string): string => text.replaceAll("Mail Service", displayName);

  const emailAddressSchema = s.string({
    description: "An email address.",
    format: "email",
    minLength: 1,
  });
  const emailAddressArraySchema = (description: string) => s.array(description, emailAddressSchema, { minItems: 1 });
  const nonEmptyStringSchema = (description: string) => s.nonEmptyString(description);
  const nullableStringSchema = (description: string) => s.nullableString(description);
  const nullableIntegerSchema = (description: string) => s.nullableInteger(description);
  const folderSchema = s.nonEmptyString("The IMAP folder path returned by list_folders.", {
    default: "INBOX",
  });
  const limitSchema = s.integer("The maximum number of email summaries to return.", {
    minimum: 1,
    maximum: 100,
    default: 20,
  });
  const uidSchema = s.positiveInteger("The IMAP UID of the message.");
  const attachmentIdSchema = nonEmptyStringSchema(
    "The IMAP body part identifier returned in an attachment metadata item.",
  );

  const addressSchema = s.requiredObject("A normalized email address.", {
    name: nullableStringSchema("The display name when one was provided."),
    email: nullableStringSchema("The email address when one was provided."),
  });

  const attachmentSchema = s.requiredObject("Attachment metadata without attachment content.", {
    attachmentId: attachmentIdSchema,
    filename: nullableStringSchema("The attachment filename when available."),
    contentType: nullableStringSchema("The attachment MIME content type when available."),
    size: nullableIntegerSchema("The attachment size in bytes when available."),
    contentId: nullableStringSchema("The attachment Content-ID when available."),
  });

  const outgoingAttachmentSchema = s.object(
    "An attachment to fetch and include in an outgoing email.",
    {
      filename: nonEmptyStringSchema("The filename to use for the outgoing attachment."),
      contentType: nonEmptyStringSchema("The MIME content type of the attachment."),
      contentUrl: s.url("The public HTTP or HTTPS URL to fetch attachment content from."),
    },
    { optional: ["contentType"] },
  );

  const outgoingAttachmentsSchema = s.array(
    "Attachments to fetch and include in the outgoing email.",
    outgoingAttachmentSchema,
    { minItems: 1, maxItems: 10 },
  );

  const transitFileSchema = s.requiredObject("A file uploaded to local transit file storage.", {
    fileId: nonEmptyStringSchema("The local transit file identifier."),
    downloadUrl: s.url("The local transit URL for downloading the file."),
    name: nonEmptyStringSchema("The file name used in transit storage."),
    mimeType: nonEmptyStringSchema("The file MIME type."),
    sizeBytes: s.integer("The stored file size in bytes.", { minimum: 0 }),
  });

  const messageSummarySchema = s.requiredObject(mailText("A lightweight Mail Service message summary."), {
    uid: uidSchema,
    messageId: nullableStringSchema("The Message-ID header when available."),
    subject: nullableStringSchema("The email subject when available."),
    from: s.nullable(addressSchema),
    to: s.array("The primary recipients parsed from the message envelope.", addressSchema),
    date: s.nullable(s.dateTime("The message date as an ISO 8601 timestamp.")),
    flags: s.array("The IMAP flags currently set on the message.", s.string("One IMAP flag.")),
    seen: s.boolean("Whether the message has the IMAP Seen flag."),
    hasAttachments: s.boolean("Whether the message has attachment parts."),
    size: nullableIntegerSchema("The message size in bytes when available."),
  });

  const outgoingFields = {
    to: emailAddressArraySchema("The primary recipient email addresses."),
    cc: emailAddressArraySchema("The carbon-copy recipient email addresses."),
    bcc: emailAddressArraySchema("The blind-carbon-copy recipient email addresses."),
    replyTo: emailAddressSchema,
    subject: s.string("The email subject."),
    text: s.string("The plain text email body."),
    html: s.string("The HTML email body."),
    attachments: outgoingAttachmentsSchema,
  };
  const sendEmailInputBaseSchema = s.object(
    mailText("The input payload for sending an email through Mail Service SMTP."),
    outgoingFields,
    { optional: ["cc", "bcc", "replyTo", "text", "html", "attachments"] },
  );

  const sendEmailInputSchema = {
    ...sendEmailInputBaseSchema,
    anyOf: [{ required: ["text"] }, { required: ["html"] }],
  } satisfies JsonSchema;

  const smtpFields = {
    messageId: nullableStringSchema("The SMTP Message-ID returned by the mail client."),
    accepted: s.array("Recipient addresses accepted by the SMTP server.", emailAddressSchema),
    rejected: s.array("Recipient addresses rejected by the SMTP server.", emailAddressSchema),
    response: s.string("The SMTP response text returned by the server."),
  };
  const sendEmailOutputSchema = s.requiredObject(
    mailText("The response returned after sending a Mail Service email."),
    smtpFields,
  );

  const folderSummarySchema = s.requiredObject(mailText("A Mail Service IMAP folder summary."), {
    path: nonEmptyStringSchema("The canonical IMAP mailbox path to pass back into folder inputs."),
    name: nonEmptyStringSchema("The decoded display name for the folder."),
    delimiter: nullableStringSchema("The mailbox hierarchy delimiter when available."),
    flags: s.array("The IMAP flags attached to this mailbox.", s.string("One IMAP mailbox flag.")),
    specialUse: nullableStringSchema("The special-use mailbox flag when available."),
  });

  const listFoldersAction: ProviderActionDefinition<"list_folders"> = defineProviderAction(service, {
    name: "list_folders",
    operationType: "read",
    description: mailText("List folders visible to the connected Mail Service account."),
    requiredScopes: [],
    inputSchema: s.object(mailText("The input payload for listing Mail Service folders."), {}),
    outputSchema: s.requiredObject(mailText("The response returned when listing Mail Service folders."), {
      folders: s.array(mailText("The folders returned by Mail Service IMAP."), folderSummarySchema),
    }),
  });

  const sendEmailAction: ProviderActionDefinition<"send_email"> = defineProviderAction(service, {
    name: "send_email",
    operationType: "write",
    description: mailText("Send an email through Mail Service SMTP."),
    requiredScopes: [],
    inputSchema: sendEmailInputSchema,
    outputSchema: sendEmailOutputSchema,
  });

  const searchEmailsAction: ProviderActionDefinition<"search_emails"> = defineProviderAction(service, {
    name: "search_emails",
    operationType: "read",
    description: mailText("Search one Mail Service folder and return lightweight email summaries."),
    requiredScopes: [],
    inputSchema: s.object(
      mailText("The input payload for searching Mail Service emails."),
      {
        folder: folderSchema,
        unseen: s.boolean("Whether to return only unread messages."),
        from: nonEmptyStringSchema("A sender search term."),
        to: nonEmptyStringSchema("A recipient search term."),
        subject: nonEmptyStringSchema("A subject search term."),
        text: nonEmptyStringSchema("A body text search term."),
        since: s.date("Only include messages on or after this YYYY-MM-DD date."),
        before: s.date("Only include messages before this YYYY-MM-DD date."),
        limit: limitSchema,
        beforeUid: s.positiveInteger("Only include message UIDs lower than this cursor."),
      },
      {
        optional: ["folder", "unseen", "from", "to", "subject", "text", "since", "before", "limit", "beforeUid"],
      },
    ),
    outputSchema: s.requiredObject(mailText("The response returned when searching Mail Service emails."), {
      folder: nonEmptyStringSchema("The IMAP folder path that was searched."),
      emails: s.array("The email summaries returned for this page.", messageSummarySchema),
      nextBeforeUid: s.nullable(s.positiveInteger("The cursor to pass as beforeUid for the next page.")),
    }),
  });

  const getEmailAction: ProviderActionDefinition<"get_email"> = defineProviderAction(service, {
    name: "get_email",
    operationType: "read",
    description: mailText("Fetch and parse one Mail Service message without marking it as read."),
    requiredScopes: [],
    inputSchema: s.object(
      mailText("The input payload for fetching one Mail Service email."),
      {
        folder: folderSchema,
        uid: uidSchema,
        expectedUidValidity: s.string(
          "For this read only, require the UIDVALIDITY previously returned by get_folder_status for the same folder. The check runs before fetching the UID.",
          { pattern: "^[1-9][0-9]*$" },
        ),
      },
      { optional: ["folder", "expectedUidValidity"] },
    ),
    outputSchema: s.requiredObject(mailText("The response returned when fetching one Mail Service email."), {
      folder: nonEmptyStringSchema("The IMAP folder path that contained the message."),
      uid: uidSchema,
      messageId: nullableStringSchema("The Message-ID header when available."),
      subject: nullableStringSchema("The email subject when available."),
      from: s.nullable(addressSchema),
      to: s.array("The primary recipients parsed from the message.", addressSchema),
      cc: s.array("The carbon-copy recipients parsed from the message.", addressSchema),
      date: s.nullable(s.dateTime("The message date as an ISO 8601 timestamp.")),
      flags: s.array("The IMAP flags currently set on the message.", s.string("One IMAP flag.")),
      seen: s.boolean("Whether the message has the IMAP Seen flag."),
      text: nullableStringSchema("The parsed plain text body within the fetch budget."),
      html: nullableStringSchema("The parsed HTML body within the fetch budget."),
      truncated: s.boolean("Whether returned body content was truncated or omitted by budget."),
      attachments: s.array("Attachment metadata parsed from the message.", attachmentSchema),
    }),
  });

  const downloadAttachmentAction: ProviderActionDefinition<"download_attachment"> = defineProviderAction(service, {
    name: "download_attachment",
    operationType: "read",
    description: mailText("Download one Mail Service attachment by IMAP body part identifier."),
    requiredScopes: [],
    inputSchema: s.object(
      mailText("The input payload for downloading one Mail Service attachment."),
      {
        folder: folderSchema,
        uid: uidSchema,
        attachmentId: attachmentIdSchema,
      },
      { optional: ["folder"] },
    ),
    outputSchema: s.requiredObject(mailText("The response returned when downloading one Mail Service attachment."), {
      folder: nonEmptyStringSchema("The IMAP folder path that contained the message."),
      uid: uidSchema,
      attachmentId: attachmentIdSchema,
      size: nullableIntegerSchema("The attachment size in bytes when available."),
      file: transitFileSchema,
    }),
  });

  const markEmailReadAction: ProviderActionDefinition<"mark_email_read"> = defineProviderAction(service, {
    name: "mark_email_read",
    operationType: "write",
    description: mailText("Mark one Mail Service message as read."),
    requiredScopes: [],
    inputSchema: s.object(
      mailText("The input payload for marking one Mail Service email as read."),
      {
        folder: folderSchema,
        uid: uidSchema,
      },
      { optional: ["folder"] },
    ),
    outputSchema: s.requiredObject(mailText("The response returned after marking one Mail Service email as read."), {
      folder: nonEmptyStringSchema("The IMAP folder path that contained the message."),
      uid: uidSchema,
      read: s.literal(true, { description: "Whether the message is now marked as read." }),
    }),
  });

  const markEmailUnreadAction: ProviderActionDefinition<"mark_email_unread"> = defineProviderAction(service, {
    name: "mark_email_unread",
    operationType: "write",
    description: mailText("Mark one Mail Service message as unread."),
    requiredScopes: [],
    inputSchema: s.object(
      mailText("The input payload for marking one Mail Service email as unread."),
      {
        folder: folderSchema,
        uid: uidSchema,
      },
      { optional: ["folder"] },
    ),
    outputSchema: s.requiredObject(mailText("The response returned after marking one Mail Service email as unread."), {
      folder: nonEmptyStringSchema("The IMAP folder path that contained the message."),
      uid: uidSchema,
      read: s.literal(false, { description: "Whether the message is now marked as read." }),
    }),
  });

  const moveEmailAction: ProviderActionDefinition<"move_email"> = defineProviderAction(service, {
    name: "move_email",
    operationType: "destructive",
    description: mailText("Move one Mail Service message to another folder."),
    requiredScopes: [],
    inputSchema: s.object(
      mailText("The input payload for moving one Mail Service email."),
      {
        folder: folderSchema,
        uid: uidSchema,
        targetFolder: nonEmptyStringSchema("The destination IMAP folder path."),
      },
      { optional: ["folder"] },
    ),
    outputSchema: s.requiredObject(mailText("The response returned after moving one Mail Service email."), {
      folder: nonEmptyStringSchema("The source IMAP folder path."),
      targetFolder: nonEmptyStringSchema("The destination IMAP folder path."),
      uid: uidSchema,
      moved: s.literal(true, { description: "Whether the message was moved." }),
    }),
  });

  const deleteEmailAction: ProviderActionDefinition<"delete_email"> = defineProviderAction(service, {
    name: "delete_email",
    operationType: "destructive",
    description: mailText("Delete one Mail Service message from a folder."),
    requiredScopes: [],
    inputSchema: s.object(
      mailText("The input payload for deleting one Mail Service email."),
      {
        folder: folderSchema,
        uid: uidSchema,
      },
      { optional: ["folder"] },
    ),
    outputSchema: s.requiredObject(mailText("The response returned after deleting one Mail Service email."), {
      folder: nonEmptyStringSchema("The IMAP folder path that contained the message."),
      uid: uidSchema,
      deleted: s.literal(true, { description: "Whether the message was deleted." }),
    }),
  });

  const folderStatusAction: ProviderActionDefinition<"get_folder_status"> = defineProviderAction(service, {
    name: "get_folder_status",
    operationType: "read",
    description: mailText("Get lightweight message counters for one Mail Service folder."),
    requiredScopes: [],
    inputSchema: s.object(
      mailText("The input payload for reading one Mail Service folder status."),
      {
        folder: folderSchema,
      },
      { optional: ["folder"] },
    ),
    outputSchema: s.requiredObject(mailText("The response returned when reading one Mail Service folder status."), {
      folder: nonEmptyStringSchema("The IMAP folder path that was checked."),
      messages: nullableIntegerSchema("The total number of messages when available."),
      recent: nullableIntegerSchema("The number of recent messages when available."),
      unseen: nullableIntegerSchema("The number of unread messages when available."),
      uidNext: nullableIntegerSchema("The next predicted IMAP UID when available."),
      uidValidity: nullableStringSchema("The mailbox UIDVALIDITY value when available."),
    }),
  });

  const replyEmailInputBaseSchema = s.object(
    mailText("The input payload for replying to one Mail Service email."),
    {
      folder: folderSchema,
      uid: uidSchema,
      to: emailAddressArraySchema("Override reply recipient email addresses."),
      cc: emailAddressArraySchema("Override carbon-copy recipient email addresses."),
      bcc: emailAddressArraySchema("Blind-carbon-copy recipient email addresses."),
      replyAll: s.boolean({
        description: "Whether to include original To and Cc recipients except the connected account.",
        default: false,
      }),
      subject: s.string("Override reply email subject."),
      text: s.string("The plain text reply body."),
      html: s.string("The HTML reply body."),
      attachments: outgoingAttachmentsSchema,
    },
    {
      optional: ["folder", "to", "cc", "bcc", "replyAll", "subject", "text", "html", "attachments"],
    },
  );

  const replyEmailInputSchema = {
    ...replyEmailInputBaseSchema,
    anyOf: [{ required: ["text"] }, { required: ["html"] }],
  } satisfies JsonSchema;

  const replyEmailAction: ProviderActionDefinition<"reply_email"> = defineProviderAction(service, {
    name: "reply_email",
    operationType: "write",
    description: mailText("Reply to one Mail Service email using SMTP reply headers and quoted content."),
    requiredScopes: [],
    inputSchema: replyEmailInputSchema,
    outputSchema: sendEmailOutputSchema,
  });

  const forwardEmailAction: ProviderActionDefinition<"forward_email"> = defineProviderAction(service, {
    name: "forward_email",
    operationType: "write",
    description: mailText("Forward one Mail Service email using SMTP with quoted original content."),
    requiredScopes: [],
    inputSchema: s.object(
      mailText("The input payload for forwarding one Mail Service email."),
      {
        folder: folderSchema,
        uid: uidSchema,
        to: emailAddressArraySchema("The forwarding recipient email addresses."),
        cc: emailAddressArraySchema("The carbon-copy recipient email addresses."),
        bcc: emailAddressArraySchema("The blind-carbon-copy recipient email addresses."),
        subject: s.string("Override forward email subject."),
        text: s.string("Additional plain text content to prepend before the forwarded message."),
        html: s.string("Additional HTML content to prepend before the forwarded message."),
        attachments: outgoingAttachmentsSchema,
      },
      { optional: ["folder", "cc", "bcc", "subject", "text", "html", "attachments"] },
    ),
    outputSchema: sendEmailOutputSchema,
  });

  const exactUid = s.positiveInteger("A UID in this mailbox, not a sequence number.", { maximum: maxImapUid });
  const expectedUidValidity = s.string(
    "Require this folder's UIDVALIDITY from get_folder_status before accessing any UIDs.",
    { pattern: "^[1-9][0-9]{0,9}$" },
  );
  const uidValidity = nullableStringSchema("UIDVALIDITY of the selected folder, when reported.");
  const uids = s.array("Distinct UIDs in one folder. Results preserve this order.", exactUid, {
    minItems: 1,
    maxItems: maxMailBatchSize,
    uniqueItems: true,
  });
  const batchFields = { folder: folderSchema, uids, expectedUidValidity };
  const batchResultFields = {
    uid: exactUid,
    status: s.stringEnum("Per-UID outcome. Inspect unknown results before retrying.", ["success", "failed", "unknown"]),
    reason: nullableStringSchema("A machine-readable reason for a failed or uncertain result."),
  };
  const batchResponse = (item: JsonSchema) =>
    s.requiredObject("Results for the selected mailbox.", {
      folder: nonEmptyStringSchema("The source folder."),
      uidValidity,
      results: s.array("One outcome per requested UID.", item),
    });
  const batchGetAction = defineProviderAction(service, {
    name: "batch_get_emails",
    operationType: "read",
    description: mailText(
      "Fetch Mail Service summaries by UID, optionally with bounded bodies and attachment metadata. Does not mark mail as read.",
    ),
    requiredScopes: [],
    inputSchema: s.object(
      "Messages to read.",
      {
        ...batchFields,
        includeBody: s.boolean({
          description: "Share a 5 MiB body fetch budget equally between all requested UIDs.",
          default: false,
        }),
      },
      { required: ["uids"] },
    ),
    outputSchema: batchResponse(
      s.object(
        "A summary and optionally the requested body.",
        {
          ...batchResultFields,
          summary: messageSummarySchema,
          body: s.requiredObject("Body parts without attachment contents.", {
            cc: s.array("Carbon-copy recipients.", addressSchema),
            text: nullableStringSchema("Plain text body."),
            html: nullableStringSchema("HTML body."),
            truncated: s.boolean("Whether the body was truncated or omitted by budget."),
            attachments: s.array("Attachment metadata.", attachmentSchema),
          }),
        },
        { optional: ["summary", "body"] },
      ),
    ),
  });
  const markBatch = (name: "batch_mark_emails_read" | "batch_mark_emails_unread", state: string) =>
    defineProviderAction(service, {
      name,
      operationType: "write",
      description: mailText("Mark Mail Service messages in one folder as " + state + " and verify each UID."),
      requiredScopes: [],
      inputSchema: s.object("Messages to mark.", batchFields, { required: ["uids"] }),
      outputSchema: batchResponse(s.requiredObject("Verified flag update.", batchResultFields)),
    });
  const flagged = s.boolean("Whether to set the IMAP Flagged flag.");
  const setFlagAction = defineProviderAction(service, {
    name: "set_email_flag",
    operationType: "write",
    description: mailText("Star or unstar one Mail Service email without changing other flags."),
    requiredScopes: [],
    inputSchema: s.object(
      "Message to star or unstar.",
      { folder: folderSchema, uid: exactUid, expectedUidValidity, flagged },
      { required: ["uid", "flagged"] },
    ),
    outputSchema: s.requiredObject("Verified star state.", {
      folder: nonEmptyStringSchema("The selected folder."),
      uidValidity,
      uid: exactUid,
      flagged,
    }),
  });

  const transferOutput = s.requiredObject(
    "Per-UID transfer results. Check both folders before retrying unknown outcomes.",
    {
      folder: nonEmptyStringSchema("The source folder."),
      uidValidity,
      targetFolder: nonEmptyStringSchema("The resolved destination folder."),
      targetUidValidity: nullableStringSchema("UIDVALIDITY of the destination when confirmed by COPYUID."),
      results: s.array(
        "One result for each requested UID.",
        s.requiredObject("A transfer outcome.", {
          ...batchResultFields,
          targetUid: s.nullableInteger("The destination UID when confirmed by the server."),
        }),
      ),
    },
  );
  const transferAction = (
    name: "batch_move_emails" | "batch_copy_emails" | "batch_trash_emails",
    description: string,
  ) =>
    defineProviderAction(service, {
      name,
      operationType: name === "batch_copy_emails" ? "write" : "destructive",
      description: mailText(description),
      requiredScopes: [],
      inputSchema:
        name === "batch_trash_emails"
          ? s.object(
              "Messages to move to Trash.",
              {
                ...batchFields,
                trashFolder: nonEmptyStringSchema(
                  "Explicit Trash path from list_folders if automatic discovery is ambiguous.",
                ),
              },
              { required: ["uids"] },
            )
          : s.object(
              "Messages to transfer.",
              {
                ...batchFields,
                targetFolder: nonEmptyStringSchema(
                  "An existing destination path from list_folders, different from the source.",
                ),
              },
              { required: ["uids", "targetFolder"] },
            ),
      outputSchema: transferOutput,
    });

  const folderPath = nonEmptyStringSchema("The full IMAP path using this account's hierarchy delimiter.");
  const newFolder = nonEmptyStringSchema("An unused full mailbox path outside the current folder.");
  const createFolderAction = defineProviderAction(service, {
    name: "create_folder",
    operationType: "write",
    description: mailText("Create a Mail Service folder. Returns created=false if it already exists."),
    requiredScopes: [],
    inputSchema: s.requiredObject("Folder to create.", { folder: folderPath }),
    outputSchema: s.requiredObject("Creation outcome.", {
      folder: folderPath,
      created: s.boolean("Whether the mailbox was newly created."),
    }),
  });
  const renameFolderAction = defineProviderAction(service, {
    name: "rename_folder",
    operationType: "destructive",
    description: mailText(
      "Rename one ordinary Mail Service folder without subfolders. INBOX and special-use folders are protected.",
    ),
    requiredScopes: [],
    inputSchema: s.requiredObject("Folder to rename.", { folder: folderPath, newFolder }),
    outputSchema: s.requiredObject("Original and updated folder paths.", { folder: folderPath, newFolder }),
  });
  const deleteFolderAction = defineProviderAction(service, {
    name: "delete_folder",
    operationType: "destructive",
    description: mailText(
      "Delete an empty ordinary Mail Service folder without subfolders. Avoid concurrent deliveries: the emptiness check and DELETE are separate commands.",
    ),
    requiredScopes: [],
    inputSchema: s.object("Folder to delete.", { folder: folderPath, expectedUidValidity }, { required: ["folder"] }),
    outputSchema: s.requiredObject("Deletion outcome.", {
      folder: folderPath,
      deleted: s.boolean("Whether the folder was deleted."),
    }),
  });

  const draftFolder = nonEmptyStringSchema(
    "Drafts folder path from list_folders. Omit to discover the special-use folder.",
  );
  const draftFields = { folder: draftFolder, uid: exactUid, expectedUidValidity };
  const saveDraftAction = defineProviderAction(service, {
    name: "save_draft",
    operationType: "write",
    description: mailText(
      "Append a new Mail Service draft without sending. A recipient and subject may be added later in a mail client. Complete encoded message limit: 5 MiB.",
    ),
    requiredScopes: [],
    inputSchema: {
      ...s.object("Draft content and optional recipients.", { ...outgoingFields, folder: draftFolder }),
      anyOf: sendEmailInputSchema.anyOf,
    },
    outputSchema: s.requiredObject("Draft save outcome. Check the Message-ID before retrying an uncertain save.", {
      folder: folderPath,
      status: s.stringEnum("Whether APPEND was confirmed. Reconcile unknown saves using messageId.", [
        "saved",
        "unknown",
      ]),
      uid: nullableIntegerSchema("Confirmed draft UID, if available."),
      uidValidity,
      messageId: nonEmptyStringSchema("Generated Message-ID for identifying the saved draft."),
    }),
  });
  const getDraftAction = defineProviderAction(service, {
    name: "get_draft",
    operationType: "read",
    description: mailText(
      "Read a non-deleted Mail Service draft by UID, including blind recipients and attachment metadata.",
    ),
    requiredScopes: [],
    inputSchema: s.object("Draft to read.", draftFields, { required: ["uid"] }),
    outputSchema: s.requiredObject("Draft contents and recipients.", {
      folder: folderPath,
      uidValidity,
      summary: messageSummarySchema,
      cc: s.array("Carbon-copy recipients.", addressSchema),
      bcc: s.array("Blind-carbon-copy recipients.", addressSchema),
      replyTo: s.array("Reply-To addresses.", addressSchema),
      text: nullableStringSchema("Plain text body."),
      html: nullableStringSchema("HTML body."),
      truncated: s.boolean("Whether body content was limited by the fetch budget."),
      attachments: s.array("Attachment metadata.", attachmentSchema),
    }),
  });

  const sendDraftAction = defineProviderAction(service, {
    name: "send_draft",
    operationType: "write",
    description: mailText(
      "Submit a complete Mail Service draft via SMTP. Concurrent calls for the same draft can send duplicate emails. Check delivery before retrying, even if the draft was retained.",
    ),
    requiredScopes: [],
    inputSchema: s.object(
      "Draft to send. Removes the draft only after full SMTP acceptance and when UIDPLUS is available.",
      {
        ...draftFields,
        saveToSent: s.boolean(
          "Append an IMAP Sent copy. Off by default to avoid duplicates on servers that save their own copy.",
        ),
        sentFolder: nonEmptyStringSchema("Explicit Sent path from list_folders. Providing it enables saveToSent."),
      },
      { required: ["uid"] },
    ),
    outputSchema: s.requiredObject("SMTP delivery and independent IMAP follow-up outcomes.", {
      ...smtpFields,
      folder: folderPath,
      uid: exactUid,
      uidValidity,
      delivery: s.stringEnum("SMTP acceptance. Never automatically resend partial or unknown results.", [
        "sent",
        "partial",
        "unknown",
      ]),
      cleanup: s.stringEnum("Whether removal of the original draft was confirmed.", ["removed", "retained", "unknown"]),
      sentCopy: s.stringEnum("Status of the optional IMAP Sent copy.", [
        "not_requested",
        "saved",
        "skipped",
        "unknown",
      ]),
    }),
  });
  const deleteDraftAction = defineProviderAction(service, {
    name: "delete_draft",
    operationType: "destructive",
    description: mailText("Move one verified Mail Service draft to Trash without permanently deleting it."),
    requiredScopes: [],
    inputSchema: s.object(
      "Draft to move to Trash.",
      {
        ...draftFields,
        trashFolder: nonEmptyStringSchema("Explicit Trash path from list_folders if automatic discovery is ambiguous."),
      },
      { required: ["uid"] },
    ),
    outputSchema: transferOutput,
  });

  return [
    sendEmailAction,
    listFoldersAction,
    searchEmailsAction,
    getEmailAction,
    downloadAttachmentAction,
    markEmailReadAction,
    markEmailUnreadAction,
    moveEmailAction,
    deleteEmailAction,
    folderStatusAction,
    replyEmailAction,
    forwardEmailAction,
    batchGetAction,
    markBatch("batch_mark_emails_read", "read"),
    markBatch("batch_mark_emails_unread", "unread"),
    setFlagAction,
    saveDraftAction,
    getDraftAction,
    sendDraftAction,
    deleteDraftAction,
    createFolderAction,
    renameFolderAction,
    deleteFolderAction,
    transferAction(
      "batch_move_emails",
      "Move Mail Service messages using MOVE or confirmed copies with UID-scoped removal.",
    ),
    transferAction("batch_copy_emails", "Copy Mail Service messages to another folder without removing the originals."),
    transferAction(
      "batch_trash_emails",
      "Move Mail Service messages into Trash without permanently deleting other messages.",
    ),
  ];
}
