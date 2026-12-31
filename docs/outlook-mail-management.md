# Outlook mail management

These Actions use the signed-in mailbox. Reading messages and folders uses the
existing `Mail.Read` permission; changes require `Mail.ReadWrite`. The examples
show the `input` object. See [Action guides](runtime-api.md#action-guides) for
the full schema and connection details.

## Find messages and keep their IDs

Use `outlook.search_messages` for keywords or a
[Graph search expression](https://learn.microsoft.com/en-us/graph/search-query-parameter#use-search-on-message-collections).
For example, find invoices in the Inbox:

```json
{
  "mailFolderId": "inbox",
  "query": "from:billing@example.org AND subject:invoice",
  "select": ["id", "subject", "receivedDateTime"],
  "top": 25
}
```

Omit `mailFolderId` to search the whole mailbox. Graph limits a search to 1,000
results. Pass a returned `nextLink` unchanged **instead of** `query` for the
next page. Use `outlook.list_messages` for OData filters, explicit sort order
or folder delta synchronization.

By default, a move can change the message ID. To keep IDs stable across moves
within the mailbox, send `immutableId: true` on each supported Action, including
every page and delta request. This sets
[Graph's immutable ID preference](https://learn.microsoft.com/en-us/graph/outlook-immutable-id)
for that request only. A copy is a new message with its own ID.

For `outlook.search_messages`, `immutableId` is a preference, not a guarantee.
Some Exchange search backends may reject it or return regular IDs. If a
search fails with the preference, retry without it. When you need a stable
ID, pass the result's `id` as `messageId` to `outlook.get_message` with
`immutableId: true` and use the returned `id`.

## Organize messages

`outlook.copy_message` takes a `messageId` and a `destinationId` (a folder ID
or well-known name). Like `outlook.move_message` and `outlook.archive_message`,
it returns the resulting message. Use its `id` for subsequent requests.

Use `outlook.update_message` with a single `messageId` or
`outlook.batch_update_messages` with `messageIds` to change at least one field:

```json
{
  "messageIds": ["<first message ID>", "<second message ID>"],
  "isRead": false,
  "categories": ["Finance"],
  "flag": { "flagStatus": "flagged" },
  "inferenceClassification": "focused"
}
```

Omitted fields stay unchanged. `categories` replaces the whole list; use `[]`
to clear it. A flag's `dueDateTime` requires `startDateTime`.

## Handle mixed batch results

Pass distinct `messageIds`. `outlook.batch_get_messages` reads up to 20 messages,
returning summary fields by default. Use `select` to request specific fields,
including `body` when needed. Graph's message `id` is always requested.

Mutations take up to 500 IDs per Action. `outlook.batch_move_messages` requires
a common `destinationId`. `outlook.batch_archive_messages` moves messages to
the Archive folder in the same mailbox, not a separate archive mailbox.
`outlook.batch_delete_messages` uses standard Graph deletion. To explicitly
move mail to Deleted Items instead, use `batch_move_messages` with
`destinationId: "deleteditems"`.

OpenConnector sends [Graph batches](https://learn.microsoft.com/en-us/graph/json-batching)
one at a time. Reads and deletes use up to 20 requests per batch.
[Moves](https://learn.microsoft.com/en-us/graph/api/message-move?view=graph-rest-1.0),
archives and [updates](https://learn.microsoft.com/en-us/graph/api/message-update?view=graph-rest-1.0)
use up to 10 because Graph returns full messages. For large messages, send
fewer IDs. If a reply exceeds the runtime's response limit, the affected
operations are marked `unknown` and are not retried.

Each HTTP request has a 30-second timeout. The Action has 30 seconds per
planned batch, up to five minutes total, including retries. A caller can
cancel earlier.

Batches are not atomic. Results follow input order even when Graph processes
requests out of order:

```json
{
  "total": 3,
  "succeeded": 1,
  "failed": 1,
  "unknown": 1,
  "results": [
    { "messageId": "a", "status": 201, "outcome": "succeeded", "newMessageId": "a2" },
    { "messageId": "b", "status": 404, "outcome": "failed", "code": "ErrorItemNotFound" },
    { "messageId": "c", "outcome": "unknown", "code": "UnknownBatchResult" }
  ]
}
```

- Keep the `newMessageId` returned by successful moves and archives.
- OpenConnector retries a message when its individual result is HTTP 429.
  If Graph returns HTTP 429 for an entire batch, only read-only batches are
  retried. Pending writes are `unknown` because Graph did not confirm their
  individual outcomes.
- Each operation is retried at most twice. Processing stops if the requested
  delay exceeds five seconds or retries run out. Respect any `retryAfterSeconds`
  before retrying. Unsent items are reported as failed with code `NotAttempted`.
- An `unknown` mutation may have succeeded. Check the mailbox before retrying,
  including when a request was interrupted and no summary was returned.

## Manage folders

Use `outlook.list_mail_folders` at the root and `outlook.list_child_folders`
with a parent `mailFolderId` to browse one level at a time. Use the same
parent ID when following a child-folder `nextLink`. To inspect an individual
folder, pass its `mailFolderId` to `outlook.get_mail_folder`.

`outlook.create_mail_folder` takes a `displayName` and optional `parentFolderId`.
Omit the parent for a root folder. Set `isHidden` only when creating a folder.
Use `outlook.update_mail_folder` with `mailFolderId` and `displayName` to rename
a folder, or `outlook.move_mail_folder` with `mailFolderId` and `destinationId`
to change its parent. **`outlook.delete_mail_folder` deletes the folder and
its contents**, including subfolders.
