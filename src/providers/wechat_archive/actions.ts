import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "wechat_archive";
const warnings = s.array("Archive coverage and parsing limitations.", s.string());
const messageId = s.string({
  pattern: "^[a-f0-9]{64}$",
  description:
    "Opaque stable message_id returned by this archive provider. Includes database identity, table, and local ID.",
});
const limit = s.integer({ minimum: 1, maximum: 500, default: 50 });
const offset = s.integer({ minimum: 0, maximum: 1_000_000, default: 0 });
const chat = s.nonEmptyString(
  "Exact username from list_sessions/resolve_chat, or an unambiguous exported display name.",
  { maxLength: 1000 },
);
const attachment = s.nullable(
  s.looseRequiredObject(
    "Source media availability. Use attachment_id with download_attachment when available is true. Source format/hash describe received bytes; download_attachment returns converted PNG metadata for supported WXGF still images.",
    {
      attachment_id: s.string(),
      status: s.string(),
      available: s.boolean(),
    },
  ),
);
const message = s.looseRequiredObject(
  "Archive message with exact identifiers, decoded content and attachment availability. Media decryption keys are omitted, including from raw fields. Unsafe integers in raw/content are decimal strings. Null means not known from the export.",
  {
    id: s.looseRequiredObject("Source identifiers; local_id alone can collide across databases.", {
      message_id: messageId,
      local_id: s.integer(),
      talker: s.string(),
      server_id_str: s.string(),
      db: s.string(),
      table: s.string(),
      database_identity: s.string(),
    }),
    kind: s.string(),
    text: s.string(),
    create_time: s.nullable(s.integer()),
    time_iso: s.nullable(s.string()),
    sender: s.nullable(s.string()),
    sender_wxid: s.nullable(s.string()),
    is_from_me: s.nullable(s.boolean()),
    content: s.nullable(
      s.looseObject(
        "Parsed content with media decryption keys removed, including refermsg for quotes, forward_items for forwarded records, links, file metadata, and voice information where exported. Serialized content containing media credentials is replaced with an omission marker.",
      ),
    ),
    attachment,
    provenance: s.looseObject("Export batch and its file modification time; this is not proof of live freshness."),
  },
);
const messageList = s.requiredObject("Matching archived messages.", {
  messages: s.array(message),
  query: s.looseObject("Pagination and query metadata."),
  freshness: s.looseObject("Archive provenance; live is always false."),
  warnings,
});
const chatEntry = s.looseRequiredObject(
  "Conversation derived from archived messages. Display name falls back to the username; unread_count is unknown.",
  {
    username: s.string(),
    display_name: s.string(),
    chat_type: s.string(),
    unread_count: s.nullable(s.integer()),
    message_count: s.integer(),
    last_timestamp: s.nullable(s.integer()),
    summary: s.string(),
  },
);
const queryFields: Record<string, JsonSchema> = {
  chat,
  keyword: s.nonEmptyString("Case-insensitive literal text, including exported quoted/forwarded content.", {
    maxLength: 2000,
  }),
  after: s.string("Exclusive time bound: Unix seconds as a string, or ISO timestamp with explicit time zone."),
  before: s.string("Exclusive time bound: Unix seconds as a string, or ISO timestamp with explicit time zone."),
  sender: s.string(
    "Exact sender wxid or exported sender name. me/self only works when is_from_me is present in the export.",
  ),
  from_me: s.boolean("Filter only when own-account identity is exported; otherwise returns an explicit error."),
  type: s.string("Exact exported kind, such as text, image, file, quote, forward_chat, or voice."),
  order: s.stringEnum(["asc", "desc"], { default: "desc", description: "Order used for pagination." }),
  display_order: s.stringEnum(["asc", "desc", "query"], {
    default: "query",
    description: "Order within the returned page.",
  }),
  include_raw: s.boolean({
    default: false,
    description:
      "Include exported database fields with media decryption keys removed. XML and other serialized content containing media credentials is replaced with an omission marker. Original data remains in the source archive.",
  }),
  limit,
  offset,
};

const transitFile = s.requiredObject("Temporary JSON file; download it through the stock transit-file service.", {
  fileId: s.string(),
  downloadUrl: s.string(),
  sizeBytes: s.integer(),
  name: s.string(),
  mimeType: s.string(),
});
const batchPath = s.string({ pattern: "^[a-f0-9]{64}\\.jsonl$" });

export const wechatArchiveActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "export_inventory",
    operationType: "read",
    description:
      "Export metadata only as a transit JSON file: available and files (path, fingerprint, mtimeMs). Fingerprints include device, inode, size, mtime and ctime. No message or manifest content is read. An empty or missing archive is unavailable.",
    inputSchema: s.object({}),
    outputSchema: transitFile,
  }),
  defineProviderAction(service, {
    name: "export_batch",
    operationType: "read",
    description:
      "Export one exact inventory batch generation as a transit JSON file. Contains status, path, fingerprint and messages (message with raw fields, dependencies mapping relative media paths to fingerprints or null). Media decryption keys are omitted from messages and inventory; original archive files are unchanged. Optional message_ids selects affected attachment records. status=retry means changed, incomplete or malformed input: do not acknowledge. Each file is atomic; there are no shifting timeline offsets.",
    inputSchema: s.object(
      {
        path: batchPath,
        fingerprint: s.nonEmptyString("Expected inventory fingerprint."),
        message_ids: s.array(messageId, { maxItems: 500 }),
      },
      { required: ["path", "fingerprint"] },
    ),
    outputSchema: transitFile,
  }),
  defineProviderAction(service, {
    name: "get_status",
    operationType: "read",
    description:
      "Inspect the received archive and latest capture result. Reports waiting_for_exports for an empty archive. Does not claim live WeChat readiness.",
    inputSchema: s.object({}),
    outputSchema: s.requiredObject("Archive status.", {
      status: s.looseObject("Availability, counts, latest export time, and latest capture result."),
      warnings,
    }),
  }),
  defineProviderAction(service, {
    name: "resolve_chat",
    operationType: "read",
    description:
      "Find archived conversations by username or exported display name. Use the returned username for subsequent reads.",
    inputSchema: s.object(
      {
        query: s.nonEmptyString("Chat ID or name to find."),
        limit: s.integer({ minimum: 1, maximum: 100, default: 10 }),
      },
      { required: ["query"] },
    ),
    outputSchema: s.requiredObject("Chat candidates.", { query: s.string(), candidates: s.array(chatEntry), warnings }),
  }),
  defineProviderAction(service, {
    name: "list_sessions",
    operationType: "read",
    description:
      "List conversations derived from exported messages, newest first. No live session state or unread count is inferred.",
    inputSchema: s.object({
      keyword: s.string("Substring of username or exported name."),
      type_filter: s.string("Comma-separated inferred chat types: private, group, official_account, unknown."),
      limit: s.integer({ minimum: 1, maximum: 200, default: 20 }),
      offset,
    }),
    outputSchema: s.requiredObject("Archived conversations.", {
      sessions: s.array(chatEntry),
      query: s.looseObject("Pagination metadata."),
      warnings,
    }),
  }),
  defineProviderAction(service, {
    name: "read_timeline",
    operationType: "read",
    description:
      "Read a conversation's archived messages, preserving parsed content and exact IDs. New received exports appear on the next request.",
    inputSchema: s.object(queryFields, { required: ["chat"] }),
    outputSchema: messageList,
  }),
  defineProviderAction(service, {
    name: "search_messages",
    operationType: "read",
    description:
      "Search archived message text and parsed quoted/forwarded content, optionally within one chat. Returns matching excerpts and full normalized messages.",
    inputSchema: s.object(
      { ...queryFields, limit: s.integer({ minimum: 1, maximum: 500, default: 20 }) },
      { required: ["keyword"] },
    ),
    outputSchema: messageList,
  }),
  defineProviderAction(service, {
    name: "get_message",
    operationType: "read",
    description:
      "Read a message's exported row and media inventory with media decryption keys removed. Serialized content containing media credentials is replaced with an omission marker. Source-machine paths in raw/inventory are provenance only; download_attachment reads received bytes.",
    inputSchema: s.object({ message_id: messageId }, { required: ["message_id"] }),
    outputSchema: s.requiredObject("Exported evidence with media credentials omitted.", {
      message,
      media_inventory: s.nullable(s.looseObject("Media inventory from capture with media decryption keys removed.")),
      warnings,
    }),
  }),
  defineProviderAction(service, {
    name: "read_message_context",
    operationType: "read",
    description:
      "Read messages around an anchor. Prefer message_id; alternatively provide chat and local_id. Ambiguous IDs across databases are rejected.",
    inputSchema: s.object({
      message_id: messageId,
      chat,
      local_id: s.integer({ minimum: 0 }),
      before_count: s.integer({ minimum: 0, maximum: 500, default: 20 }),
      after_count: s.integer({ minimum: 0, maximum: 500, default: 20 }),
      include_anchor: s.boolean({ default: true }),
      display_order: s.stringEnum(["asc", "desc"], { default: "asc" }),
      include_raw: queryFields.include_raw!,
    }),
    outputSchema: messageList,
  }),
  defineProviderAction(service, {
    name: "download_attachment",
    operationType: "read",
    description:
      "Download a received attachment. WXGF v2 still images are converted to PNG with transparency preserved; originals stay only in the synced archive and are never returned or copied to transit storage. Unsupported or animated WXGF returns an error, never a partial preview. Other formats, including SILK audio, retain their original bytes. Cannot fetch missing files from WeChat.",
    inputSchema: s.object(
      {
        attachment_id: s.string({ pattern: "^[a-f0-9]{64}$" }),
        batch_path: batchPath,
        batch_fingerprint: s.string("Expected batch generation for incremental reads."),
        message_id: messageId,
      },
      { required: ["attachment_id"] },
    ),
    outputSchema: s.requiredObject("Received file download.", {
      file: s.requiredObject("Open Connector transit file.", {
        fileId: s.string(),
        downloadUrl: s.string(),
        sizeBytes: s.integer(),
        name: s.string(),
        mimeType: s.string(),
      }),
      attachment,
      message_id: messageId,
    }),
  }),
];
