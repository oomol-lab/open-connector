import type { TransitFileWriter } from "../../core/types.ts";
import type { ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ArchiveRow, ArchiveSnapshot } from "./archive.ts";
import type { WechatImages } from "./images.ts";

import { openAsBlob } from "node:fs";
import { basename } from "node:path";
import {
  optionalBoolean,
  optionalInteger,
  optionalRawString,
  optionalRecord,
  optionalString,
  requiredString,
} from "../../core/cast.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { fileFingerprint } from "./archive.ts";
import { WechatArchive } from "./archive.ts";
import { archiveInventory, exportBatch, withArchiveAttachment } from "./incremental.ts";
import { publicExport } from "./response.ts";

export interface ArchiveContext {
  archive: WechatArchive;
  images?: WechatImages;
  transitFiles?: TransitFileWriter;
  signal?: AbortSignal;
}
interface Chat {
  username: string;
  display_name: string;
  chat_type: string;
  unread_count: null;
  message_count: number;
  last_timestamp: number | null;
  summary: string;
}
const limitations = [
  "Archive data only; not a live WeChat view or proof of complete phone history.",
  "Contact names come from the synced directory when available. Unread counts and own-account identity may be unavailable.",
  "Repeated rows are combined by database identity/table/local ID, using batch file modification time. Deleted messages remain in the archive; absence from the live store cannot be established from these exports.",
];

function talker(row: ArchiveRow): string {
  return optionalString(row.raw.talker) ?? `unresolved:${row.selector.database_identity}:${row.selector.table}`;
}
function senderName(row: ArchiveRow, snapshot: ArchiveSnapshot): string | undefined {
  const id = optionalString(row.raw.sender_wxid);
  return (id && snapshot.contactNames.get(id)) ?? optionalString(row.raw.sender_display_name);
}
function timestamp(row: ArchiveRow): number | null {
  const value = optionalInteger(row.raw.create_time);
  return value !== undefined && value >= 0 && value <= 253402300799 ? value : null;
}
function messageText(row: ArchiveRow): string {
  const parsed = optionalRecord(row.raw.message_content_parsed);
  if (row.raw.kind_name === "quote")
    return publicExport(optionalRawString(parsed?.title) ?? optionalRawString(row.raw.content_summary) ?? "");
  return publicExport(
    optionalRawString(row.raw.content_summary) ??
      (row.raw.kind_name === "text" ? (optionalRawString(row.raw.message_content) ?? "") : ""),
  );
}
function chatType(username: string): string {
  if (username.endsWith("@chatroom")) return "group";
  if (username.startsWith("gh_")) return "official_account";
  if (username.startsWith("wxid_")) return "private";
  return "unknown";
}
function compareRows(a: ArchiveRow, b: ArchiveRow): number {
  // Match the native reader: sort_seq first, then local_id. Keep 64-bit sequence precision.
  let aSequence =
    typeof a.raw.sort_seq === "bigint" || (typeof a.raw.sort_seq === "number" && Number.isInteger(a.raw.sort_seq))
      ? BigInt(a.raw.sort_seq)
      : 0n;
  let bSequence =
    typeof b.raw.sort_seq === "bigint" || (typeof b.raw.sort_seq === "number" && Number.isInteger(b.raw.sort_seq))
      ? BigInt(b.raw.sort_seq)
      : 0n;
  if (aSequence === 0n && bSequence === 0n) {
    aSequence = BigInt(timestamp(a) ?? 0);
    bSequence = BigInt(timestamp(b) ?? 0);
  }
  return (
    (aSequence < bSequence ? -1 : aSequence > bSequence ? 1 : 0) ||
    Number(a.raw.local_id) - Number(b.raw.local_id) ||
    a.messageId.localeCompare(b.messageId)
  );
}
function chats(snapshot: ArchiveSnapshot): Chat[] {
  const result = new Map<string, Chat>();
  for (const row of [...snapshot.rows].sort(compareRows)) {
    const username = talker(row);
    const prior = result.get(username);
    result.set(username, {
      username,
      display_name:
        snapshot.contactNames.get(username) ??
        optionalString(row.raw.talker_display_name) ??
        prior?.display_name ??
        username,
      chat_type: chatType(username),
      unread_count: null,
      message_count: (prior?.message_count ?? 0) + 1,
      last_timestamp: timestamp(row),
      summary: messageText(row),
    });
  }
  return [...result.values()].sort(
    (a, b) => (b.last_timestamp ?? 0) - (a.last_timestamp ?? 0) || a.username.localeCompare(b.username),
  );
}
function resolveChat(snapshot: ArchiveSnapshot, query: string): string {
  const all = chats(snapshot);
  const exact = all.find((chat) => chat.username === query);
  if (exact) return exact.username;
  const matched = all.filter((chat) => chat.display_name.toLowerCase().includes(query.toLowerCase()));
  if (matched.length === 1) return matched[0]!.username;
  throw new ProviderRequestError(
    matched.length ? 409 : 404,
    matched.length
      ? "Chat name is ambiguous; use an exact username from resolve_chat."
      : "Chat not present in the received archive.",
  );
}
function bounded(input: Record<string, unknown>, name: string, fallback: number, maximum: number, minimum = 0): number {
  const value = input[name] === undefined ? fallback : optionalInteger(input[name]);
  if (value === undefined || value < minimum || value > maximum)
    throw new ProviderRequestError(400, `${name} must be an integer from ${minimum} to ${maximum}.`);
  return value;
}
function dateBound(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) return Number(value);
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    const result = Date.parse(value) / 1000;
    if (Number.isFinite(result)) return result;
  }
  throw new ProviderRequestError(
    400,
    "Time bounds require Unix seconds or an ISO timestamp with an explicit time zone.",
  );
}
function stringContents(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(stringContents).join("\n");
  const record = optionalRecord(value);
  return record ? Object.values(record).map(stringContents).join("\n") : "";
}
function searchText(row: ArchiveRow): string {
  return `${messageText(row)}\n${stringContents(publicExport(row.raw.message_content_parsed ?? null))}`;
}
function attachment(row: ArchiveRow, snapshot: ArchiveSnapshot): Record<string, unknown> | null {
  const event = snapshot.media.get(row.mediaId);
  if (!event) {
    const kind = row.raw.kind_name;
    return ["image", "video", "voice", "file", "sticker", "app", "forward_chat"].includes(String(kind))
      ? { attachment_id: row.mediaId, status: "not_exported", available: false }
      : null;
  }
  const stored = optionalRecord(event.stored);
  const hash = optionalString(stored?.sha256);
  const format = optionalString(stored?.format);
  // Source-machine absolute paths are provenance only. Never use them for local file access.
  const relative =
    hash && /^[a-f0-9]{64}$/.test(hash) && format && /^[a-z0-9]+$/.test(format)
      ? `attachments/${hash}.${format}`
      : null;
  const stats = relative ? snapshot.files.get(relative) : undefined;
  const available = event.status === "resolved" && !!stats && stats.size === stored?.size;
  return publicExport({
    attachment_id: row.mediaId,
    status: event.status,
    available,
    archive_path: available ? relative : null,
    format: format ?? null,
    original_name:
      row.raw.kind_name === "file"
        ? (optionalString(optionalRecord(row.raw.message_content_parsed)?.title) ?? null)
        : null,
    size_bytes: stored?.size ?? null,
    sha256: hash ?? null,
    representation: stored?.representation ?? null,
    verification: stored?.verification ?? null,
    error: event.error ?? null,
  });
}
function normalized(row: ArchiveRow, snapshot: ArchiveSnapshot, includeRaw = false): Record<string, unknown> {
  const time = timestamp(row);
  const username = talker(row);
  return publicExport({
    id: { message_id: row.messageId, talker: username, ...row.selector },
    kind: optionalString(row.raw.kind_name) ?? "unknown",
    create_time: time,
    time_iso: time === null ? null : new Date(time * 1000).toISOString(),
    time: optionalRawString(row.raw.create_time_human) ?? null,
    text: messageText(row),
    sender: senderName(row, snapshot) ?? optionalString(row.raw.sender_wxid) ?? null,
    sender_wxid: optionalString(row.raw.sender_wxid) ?? null,
    is_from_me: optionalBoolean(row.raw.is_from_me) ?? null,
    chat: {
      talker: username,
      display_name: snapshot.contactNames.get(username) ?? optionalString(row.raw.talker_display_name) ?? username,
      chat_type: chatType(username),
    },
    content: row.raw.message_content_parsed ?? null,
    attachment: attachment(row, snapshot),
    provenance: { batch_id: row.batchId, exported_at: new Date(row.modifiedAt).toISOString() },
    raw: includeRaw ? row.raw : undefined,
  });
}
function envelope(
  snapshot: ArchiveSnapshot,
  messages: unknown[],
  query: Record<string, unknown>,
): Record<string, unknown> {
  return publicExport({
    messages,
    query,
    freshness: { message_source: "export_archive", latest_export_at: snapshot.latestExportAt, live: false },
    warnings: [...limitations, ...snapshot.warnings],
  });
}
function selectMessage(snapshot: ArchiveSnapshot, input: Record<string, unknown>): ArchiveRow {
  const messageId = optionalString(input.message_id);
  if (messageId) {
    const row = snapshot.rows.find((row) => row.messageId === messageId);
    if (!row) throw new ProviderRequestError(404, "Message not present in the received archive.");
    if (input.chat && talker(row) !== resolveChat(snapshot, requiredString(input.chat, "chat")))
      throw new ProviderRequestError(400, "Message does not belong to the requested chat.");
    return row;
  }
  const chat = resolveChat(snapshot, requiredString(input.chat, "chat"));
  const id = bounded(input, "local_id", -1, Number.MAX_SAFE_INTEGER);
  const matches = snapshot.rows.filter((row) => talker(row) === chat && row.raw.local_id === id);
  if (matches.length !== 1)
    throw new ProviderRequestError(
      matches.length ? 409 : 404,
      matches.length ? "Local ID occurs in multiple databases; use the exact message_id." : "Message not found.",
    );
  return matches[0]!;
}

/** Read-only actions over received WeChat export archives. */
export const wechatArchiveHandlers: Record<string, ProviderRuntimeHandler<ArchiveContext>> = {
  async export_inventory(_input, context) {
    if (!context.transitFiles) throw new ProviderRequestError(503, "Transit file storage is unavailable.");
    const inventory = await archiveInventory(context.archive.root);
    return context.transitFiles.create(
      new File([JSON.stringify(inventory)], "wechat-inventory.json", { type: "application/json" }),
    );
  },
  async export_batch(input, context) {
    if (!context.transitFiles) throw new ProviderRequestError(503, "Transit file storage is unavailable.");
    const path = requiredString(input.path, "path");
    const fingerprint = requiredString(input.fingerprint, "fingerprint");
    let page;
    try {
      const ids = input.message_ids === undefined ? undefined : input.message_ids;
      if (
        ids !== undefined &&
        (!Array.isArray(ids) ||
          ids.length > 500 ||
          ids.some((id) => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)))
      )
        throw new Error("Invalid message_ids");
      const result = await exportBatch(context.archive, path, fingerprint, ids as string[] | undefined);
      page = {
        status: "ok",
        path,
        fingerprint,
        warnings: result.snapshot.warnings,
        messages: result.snapshot.rows.map((row) => ({
          message: {
            ...normalized(row, result.snapshot, true),
            media_inventory: publicExport(result.snapshot.media.get(row.mediaId) ?? null),
          },
          dependencies: result.dependencies.get(row.messageId),
        })),
      };
    } catch (error) {
      // A stale plan must be replanned, never acknowledged or retried forever with its old fingerprint.
      page = { status: "retry", path, fingerprint, error: error instanceof Error ? error.message : String(error) };
    }
    return context.transitFiles.create(
      new File([JSON.stringify(publicExport(page))], "wechat-batch.json", { type: "application/json" }),
    );
  },
  async get_status(_input, context) {
    const snapshot = await context.archive.snapshot();
    return publicExport({
      status: {
        readiness: snapshot.warnings.length ? "degraded" : snapshot.rows.length ? "ready" : "waiting_for_exports",
        archive_exists: snapshot.exists,
        archive_path: context.archive.root,
        messages: snapshot.rows.length,
        chats: chats(snapshot).length,
        batches: snapshot.batchCount,
        media_manifests: snapshot.media.size,
        latest_export_at: snapshot.latestExportAt,
        last_capture_result: snapshot.latestRun,
      },
      warnings: [...limitations, ...snapshot.warnings],
    });
  },
  async resolve_chat(input, context) {
    const snapshot = await context.archive.snapshot();
    const query = requiredString(input.query, "query");
    const candidates = chats(snapshot).filter((chat) =>
      `${chat.username}\n${chat.display_name}`.toLowerCase().includes(query.toLowerCase()),
    );
    return publicExport({
      query,
      candidates: candidates.slice(0, bounded(input, "limit", 10, 100, 1)),
      warnings: [...limitations, ...snapshot.warnings],
    });
  },
  async list_sessions(input, context) {
    const snapshot = await context.archive.snapshot();
    const keyword = (optionalString(input.keyword) ?? "").toLowerCase();
    const types = optionalString(input.type_filter)
      ?.split(",")
      .map((type) => type.trim());
    const sessions = chats(snapshot).filter(
      (chat) =>
        `${chat.username}\n${chat.display_name}`.toLowerCase().includes(keyword) &&
        (!types || types.includes(chat.chat_type)),
    );
    const offset = bounded(input, "offset", 0, 1_000_000);
    const limit = bounded(input, "limit", 20, 200, 1);
    return publicExport({
      sessions: sessions.slice(offset, offset + limit),
      query: { offset, limit, total: sessions.length, has_more: offset + limit < sessions.length },
      warnings: [...limitations, ...snapshot.warnings],
    });
  },
  async read_timeline(input, context) {
    return queryMessages(input, context, false);
  },
  async search_messages(input, context) {
    return queryMessages(input, context, true);
  },
  async get_message(input, context) {
    const snapshot = await context.archive.snapshot();
    const row = selectMessage(snapshot, input);
    return publicExport({
      message: normalized(row, snapshot, true),
      media_inventory: publicExport(snapshot.media.get(row.mediaId) ?? null),
      warnings: [...limitations, ...snapshot.warnings],
    });
  },
  async read_message_context(input, context) {
    const snapshot = await context.archive.snapshot();
    const anchor = selectMessage(snapshot, input);
    const rows = snapshot.rows.filter((row) => talker(row) === talker(anchor)).sort(compareRows);
    const index = rows.findIndex((row) => row.messageId === anchor.messageId);
    const before = bounded(input, "before_count", 20, 500);
    const after = bounded(input, "after_count", 20, 500);
    let selected = rows.slice(Math.max(0, index - before), index + after + 1);
    if (input.include_anchor === false) selected = selected.filter((row) => row !== anchor);
    if (input.display_order === "desc") selected.reverse();
    const messages = selected.map((row) => ({
      ...normalized(row, snapshot, input.include_raw === true),
      context_role: row === anchor ? "anchor" : compareRows(row, anchor) < 0 ? "before" : "after",
    }));
    return envelope(snapshot, messages, {
      anchor_message_id: anchor.messageId,
      before_count: before,
      after_count: after,
    });
  },
  async download_attachment(input, context) {
    const incremental = input.batch_path !== undefined;
    const snapshot = incremental
      ? (
          await exportBatch(
            context.archive,
            requiredString(input.batch_path, "batch_path"),
            requiredString(input.batch_fingerprint, "batch_fingerprint"),
            [requiredString(input.message_id, "message_id")],
          )
        ).snapshot
      : await context.archive.snapshot();
    const id = requiredString(input.attachment_id, "attachment_id");
    const row = snapshot.rows.find((row) => row.mediaId === id);
    if (!row) throw new ProviderRequestError(404, "Attachment does not belong to a current archived message revision.");
    const info = attachment(row, snapshot);
    if (!info?.available)
      throw new ProviderRequestError(409, "Original attachment bytes have not been received for this message.", info);
    const transit = context.transitFiles;
    if (!transit?.createFromStream)
      throw new ProviderRequestError(503, "WeChat downloads require local streaming storage.");
    const relative = requiredString(info.archive_path, "archive_path");
    return withArchiveAttachment(
      context.archive.root,
      relative,
      fileFingerprint(snapshot.files.get(relative)!),
      context.signal,
      async (attachment) => {
        let body = attachment.body,
          size = attachment.size,
          downloadInfo = info;
        const format = String(info.format);
        const originalName = optionalString(info.original_name);
        let name = originalName
          ? basename(originalName.replaceAll("\\", "/")).replace(/\p{Cc}/gu, "")
          : basename(relative);
        const mimeTypes: Record<string, string> = {
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          png: "image/png",
          gif: "image/gif",
          webp: "image/webp",
          mp4: "video/mp4",
          pdf: "application/pdf",
          mp3: "audio/mpeg",
        };
        let mimeType = mimeTypes[format] ?? "application/octet-stream";
        if (attachment.wxgf) {
          if (!context.images) throw new ProviderRequestError(503, "WeChat image conversion is unavailable.");
          const image = await context.images.convert(attachment, context.signal);
          size = image.size_bytes;
          body = (await openAsBlob(image.path)).stream();
          mimeType = "image/png";
          name = image.sha256 + ".png";
          downloadInfo = {
            ...info,
            archive_path: null,
            format: "png",
            size_bytes: size,
            sha256: image.sha256,
            width: image.width,
            height: image.height,
            representation: "converted_image",
            verification: "decoded_and_hashed",
            source_format: info.format,
            source_sha256: image.source_sha256,
          };
        }
        const file = await transit.createFromStream!({
          body,
          name: name || basename(relative),
          mimeType,

          signal: context.signal,
        });
        return { file, attachment: downloadInfo, message_id: row.messageId };
      },
    );
  },
};

async function queryMessages(
  input: Record<string, unknown>,
  context: ArchiveContext,
  search: boolean,
): Promise<Record<string, unknown>> {
  const snapshot = await context.archive.snapshot();
  const chatQuery = search ? optionalString(input.chat) : requiredString(input.chat, "chat");
  const chat = chatQuery ? resolveChat(snapshot, chatQuery) : undefined;
  const keyword = search ? requiredString(input.keyword, "keyword") : optionalString(input.keyword);
  const after = dateBound(input.after);
  const before = dateBound(input.before);
  const sender = optionalString(input.sender);
  const fromMe = sender === "me" || sender === "self" ? true : optionalBoolean(input.from_me);
  if (fromMe !== undefined && !snapshot.rows.some((row) => typeof row.raw.is_from_me === "boolean"))
    throw new ProviderRequestError(
      409,
      "The export has no own-account identity. Filter by an explicit sender wxid instead.",
    );
  const type = optionalString(input.type);
  let rows = snapshot.rows
    .filter((row) => {
      const time = timestamp(row);
      return (
        (!chat || talker(row) === chat) &&
        (after === undefined || (time !== null && time > after)) &&
        (before === undefined || (time !== null && time < before)) &&
        (!type || row.raw.kind_name === type) &&
        (fromMe === undefined || row.raw.is_from_me === fromMe) &&
        (!sender ||
          sender === "me" ||
          sender === "self" ||
          row.raw.sender_wxid === sender ||
          senderName(row, snapshot)?.toLowerCase().includes(sender.toLowerCase())) &&
        (!keyword || searchText(row).toLowerCase().includes(keyword.toLowerCase()))
      );
    })
    .sort(compareRows);
  if (input.order !== "asc") rows.reverse();
  const offset = bounded(input, "offset", 0, 1_000_000);
  const limit = bounded(input, "limit", search ? 20 : 50, 500, 1);
  let selected = rows.slice(offset, offset + limit);
  if (input.display_order === "asc") selected = selected.sort(compareRows);
  if (input.display_order === "desc") selected = selected.sort((a, b) => compareRows(b, a));
  const messages = selected.map((row) => {
    const message = normalized(row, snapshot, input.include_raw === true);
    if (search && keyword) {
      const text = searchText(row);
      const start = Math.max(0, text.toLowerCase().indexOf(keyword.toLowerCase()) - 80);
      message.match = text.slice(start, start + 500);
    }
    return message;
  });
  return envelope(snapshot, messages, {
    chat,
    keyword,
    offset,
    limit,
    total: rows.length,
    has_more: offset + limit < rows.length,
  });
}
