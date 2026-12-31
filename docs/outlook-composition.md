# Outlook drafts, attachments and inbox rules

Use the `outlook` connection for the signed-in mailbox. The examples below show the
`input` object for an Action. See [Action guides](runtime-api.md#action-guides) for
the full schema and connection details.

## Reply or forward

`outlook.reply_email`, `outlook.reply_all` and `outlook.forward_email` submit mail
immediately with `Mail.Send`. A successful submission does not confirm delivery.
To review first, use `outlook.create_reply_draft`, `outlook.create_reply_all_draft`
or `outlook.create_forward_draft` with `Mail.ReadWrite`. For example, to draft a
forward:

```json
{
  "messageId": "<original message ID>",
  "toRecipients": ["reviewer@example.org"],
  "comment": "Could you review the attached report?"
}
```

Forwards require at least one primary recipient. Use either `comment` to prepend
text or `body` to replace the body, with `isHtml: true` for HTML. Use the **new
draft's** `id`, not the original message ID, as `messageId` for
`outlook.update_draft`, attachment edits and finally `outlook.send_draft`.

## Attach files

Upload to [transit storage](runtime-api.md#transit-files) in the same runtime
scope, or reuse a `fileId` from `outlook.download_attachment`. File references
accept optional `name` and `mimeType` overrides, not local paths or download URLs.

For small files, `outlook.create_draft` and `outlook.send_email` accept up to 20
files totaling **less than 3 MiB** in one request:

```json
{
  "subject": "Weekly report",
  "body": "Here is the report.",
  "toRecipients": ["reviewer@example.org"],
  "attachments": [{ "fileId": "<transit file ID>", "name": "report.pdf" }]
}
```

To attach a file separately without sending, use `outlook.add_attachment`:

```json
{
  "messageId": "<draft ID>",
  "file": { "fileId": "<transit file ID>" }
}
```

- Below 3 MiB, the complete JSON request including Base64 must fit 4 MiB.
  If it doesn't, attach multiple files separately or reduce a single file's size.
- From 3 through 150 MiB, `add_attachment` uses a
  [Graph upload session](https://learn.microsoft.com/en-us/graph/outlook-large-attachments)
  and sends sequential chunks to `outlook.office.com`. Transit storage and mailbox
  message-size limits may be lower.
- If an upload times out or the final response is ambiguous, check
  `outlook.list_attachments` before retrying. A retry starts a new upload and
  can create a duplicate. To remove an attachment, pass `messageId` and
  `attachmentId` to `outlook.delete_attachment`.

## Categories and inbox rules

Reading mailbox settings, categories or rules uses `MailboxSettings.Read`;
modifying them uses `MailboxSettings.ReadWrite`. For either list Action, pass
the returned `nextLink` unchanged to the same Action until it is null.

Use `outlook.list_categories` to find a `categoryId` for `outlook.get_category`,
`outlook.update_category` or `outlook.delete_category`. To create a category,
pass a unique `displayName` and a `color` (`none` or `preset0` through `preset24`)
to `outlook.create_category`. [Graph only permits color changes](https://learn.microsoft.com/en-us/graph/api/outlookcategory-update?view=graph-rest-1.0).
Use the display name, not the category ID, when assigning categories.

Use `outlook.create_inbox_rule` to organize future mail. Start with a disabled
rule and use a folder ID from `outlook.list_mail_folders`:

```json
{
  "displayName": "Development",
  "sequence": 1,
  "isEnabled": false,
  "conditions": { "fromAddresses": ["bot@example.org"], "subjectContains": ["Review"] },
  "exceptions": { "sentToAddresses": ["ops@example.org"] },
  "actions": { "moveToFolder": "<folder ID>", "assignCategories": ["Work"], "stopProcessingRules": true }
}
```

Specify at least one condition. Conditions and exceptions accept `subjectContains`,
`bodyContains`, `bodyOrSubjectContains`, `senderContains`, `recipientContains`,
`headerContains`, `categories`, `fromAddresses`, `sentToAddresses`, `hasAttachments`
(true) and `importance`. Write addresses as arrays of strings; reads return
Graph recipient objects. Supported actions are `moveToFolder`, `copyToFolder`,
`assignCategories`, `markAsRead`, `markImportance` and `stopProcessingRules`.

Find and inspect rules using `outlook.list_inbox_rules` and
`outlook.get_inbox_rule`. To enable a reviewed rule, pass
`{ "ruleId": "<rule ID>", "isEnabled": true }` to `outlook.update_inbox_rule`.
Omitted top-level fields stay unchanged. If you supply `actions`, `conditions`
or `exceptions`, [Graph replaces that entire object](https://learn.microsoft.com/en-us/graph/api/messagerule-update?view=graph-rest-1.0#example).
For example, sending only `"actions": { "markAsRead": true }` drops the
existing move and category actions. Include every effect you want to keep.

If a rule has unsupported effects such as forwarding, redirection or deletion,
the only allowed update is to set `isEnabled` to false on its own.
`outlook.delete_inbox_rule` removes the rule by ID.
