# IMAP mailbox management and drafts

These Actions use the existing `generic_imap`, `netease_mail`,
`netease_enterprise_mail` and `qq_mail` connections. Substitute your service
prefix, for example `qq_mail.batch_get_emails`. The examples show the Action
`input`. See [Action guides](runtime-api.md#action-guides) for full schemas
and [Workers deployment](cloudflare.md#provider-runtime-compatibility) for
outbound TCP and TLS requirements.

## Identify messages within one folder

Use `list_folders` for full, case-sensitive mailbox paths and the server's
hierarchy delimiter. Use `get_folder_status` to record the folder's
`uidValidity` and `search_emails` to find UIDs. A UID is **not** a sequence
number. It identifies a message only within one folder and one UIDVALIDITY
epoch. Keep the folder, UID and UIDVALIDITY together.

Pass the decimal string as `expectedUidValidity` when using a cached UID. If
it no longer matches, refresh the list; do not retry with the stale UID. The
check is optional, but recommended, especially before writes. A move or copy
can assign a new UID at the destination.

## Read and organize messages

`batch_get_emails` reads 1–100 distinct UIDs from one folder (default:
`INBOX`). It returns summaries without marking messages read. Set
`includeBody` to also fetch text, HTML, CC and attachment metadata:

```json
{
  "folder": "INBOX",
  "expectedUidValidity": "42",
  "uids": [381, 377, 364],
  "includeBody": true
}
```

The 5 MiB body fetch budget is divided equally between the requested UIDs.
Check `body.truncated` and use `get_email` for a larger per-message budget or
`download_attachment` for a specific attachment.

| Action                                               | Input beyond the source folder and optional UIDVALIDITY                    |
| ---------------------------------------------------- | -------------------------------------------------------------------------- |
| `batch_mark_emails_read`, `batch_mark_emails_unread` | `uids`; only the Seen flag changes                                         |
| `set_email_flag`                                     | One `uid` and `flagged: true` to star, or `false` to unstar                |
| `batch_copy_emails`, `batch_move_emails`             | `uids` and an existing, different `targetFolder`                           |
| `batch_trash_emails`                                 | `uids` and optionally `trashFolder`; moves to Trash, not a permanent purge |

Each batch returns `results` in input order. A successful request can contain
a mix of outcomes:

- `success`: the requested state or destination UID was confirmed.
- `failed`: inspect `reason`, for example `not_found` for a missing source UID
  or `body_unavailable` if the message disappeared mid-read. Connection or
  server failures during a read fail the request.
- `unknown`: reconcile the affected UIDs before retrying. A successful copy
  may not have returned a UID mapping. If `targetUid` is known but removal
  was not confirmed, check both folders; repeating the move may create a duplicate.

The transfer Actions prefer [UID MOVE](https://www.rfc-editor.org/rfc/rfc6851).
Without MOVE, they require [UIDPLUS](https://www.rfc-editor.org/rfc/rfc4315)
for moves: only source UIDs confirmed by COPYUID are eligible for UID EXPUNGE.
These Actions never use a mailbox-wide EXPUNGE. Copy alone does not require
either extension. A confirmed destination uses `targetFolder`, `targetUid`
and `targetUidValidity`.

## Manage folders

Use `create_folder` with `folder`, or `rename_folder` with `folder` and
`newFolder`. Use the account's delimiter, not a hard-coded slash. Creation
returns `created: false` when the server reports an existing folder.

Only ordinary leaf folders may be renamed or deleted. INBOX, special-use
folders and parents are protected. `delete_folder` takes `folder` and an
optional `expectedUidValidity`. It requires a confirmed zero message count.
Avoid concurrent deliveries or changes: STATUS and DELETE are separate IMAP
commands and cannot guarantee atomic deletion of an empty folder.

## Save, review and send a draft

`save_draft` appends a **new** draft. Provide `text` or `html`; recipients
and subject can be filled in later using a mail client. As with `send_email`,
attachments use public HTTP(S) URLs, not local paths. The entire encoded
draft, including headers and attachment encoding, must fit in 5 MiB.

```json
{
  "to": ["reader@example.org"],
  "subject": "Review",
  "text": "Here is the updated proposal."
}
```

The connector discovers Drafts, Trash and Sent using IMAP mailbox metadata.
If the result is missing or ambiguous, select an explicit `folder` for
Drafts, `trashFolder` for Trash or `sentFolder` for Sent from `list_folders`.
Do not point these at INBOX or a folder with a different special use.

Use the saved UID, not the last sequence number. A `status` of `saved` with
`uid: null` means the server accepted the draft but its UID could not be
confirmed. A `status` of `unknown` means the APPEND acknowledgement may
have been lost. In either case, look for the generated `messageId` in the
draft folder before continuing; do not blindly append the same draft again.
Pass the same reference to `get_draft`, `send_draft` or `delete_draft`:

```json
{ "folder": "Drafts", "uid": 7, "expectedUidValidity": "42" }
```

Review the recipients, including Bcc, with `get_draft`. Only non-deleted
messages with the Draft flag are accepted. `delete_draft` moves one draft
to Trash and returns a single transfer result.

`send_draft` submits the complete message from the connected account. It
requires recipients, preserves MIME body bytes and removes Bcc from the
visible headers. The result separates three independent outcomes:

- `delivery`: `sent` means SMTP accepted all recipients, not that mail reached
  their inboxes. For `partial`, inspect `accepted` and `rejected`. For
  `unknown`, verify submission with the mail service. **Do not blindly retry.**
- `sentCopy`: copying to Sent is off by default because some servers do this
  automatically. Set `saveToSent: true` or specify `sentFolder` to opt in.
- `cleanup`: `removed`, `retained` or `unknown`. The original is retained on
  partial or uncertain submission, an unconfirmed requested Sent copy, or
  when UID-scoped removal is unavailable. A missing or changed draft during
  the post-send check produces `unknown`. If SMTP succeeded, reconcile the
  draft independently; **do not resend because cleanup failed**.
