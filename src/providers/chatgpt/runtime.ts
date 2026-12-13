import type { TransitFileWriter } from "../../core/types.ts";
import type { ProviderRuntimeHandler } from "../provider-executors.ts";
import type { BrowserResult } from "./browser-policy.ts";

import {
  optionalBoolean,
  optionalInteger,
  optionalNumber,
  optionalRecord,
  optionalString,
  requiredRecord,
  requiredString,
} from "../../core/cast.ts";
import { assertPublicHttpUrl } from "../../core/request.ts";
import { ProviderRequestError, providerFetch } from "../provider-runtime.ts";

export interface ChatGPTContext {
  read: (path: string) => Promise<BrowserResult>;
  downloadFile?: (url: URL, accountId: string) => Promise<Response>;
  signal?: AbortSignal;
  transitFiles?: TransitFileWriter;
}
interface Attachment {
  index: number;
  id: string | null;
  name: string;
  mimeType: string;
  available: boolean;
}
export interface HistoryMessage {
  id: string;
  conversationId: string;
  role: string;
  text: string;
  createdAt: string | null;
  updatedAt: string | null;
  parentId: string | null;
  active: boolean;
  attachments: Attachment[];
}
async function request(context: ChatGPTContext, path: string): Promise<Record<string, unknown>> {
  return (await context.read(path)).data;
}
function count(input: Record<string, unknown>, maximum: number): number {
  const limit = input.limit === undefined ? 100 : optionalInteger(input.limit);
  if (limit === undefined || limit < 1 || limit > maximum) throw new ProviderRequestError(400, "Invalid page size.");
  return limit;
}
function id(value: unknown): string {
  const result = requiredString(value, "conversation ID");
  if (!/^[a-zA-Z0-9_-]+$/.test(result)) throw new ProviderRequestError(400, "Invalid conversation ID.");
  return result;
}
function date(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value * 1000).toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return null;
}
export interface HistoryConversation {
  id: string;
  title: string;
  createdAt: string | null;
  updatedAt: string | null;
  archived: boolean;
}
export function conversationSummary(row: Record<string, unknown>, fallbackId?: string): HistoryConversation {
  return {
    id: requiredString(row.id || row.conversation_id || fallbackId, "conversation ID"),
    title: optionalString(row.title) || "ChatGPT conversation",
    createdAt: date(row.create_time),
    updatedAt: date(row.update_time),
    archived: optionalBoolean(row.is_archived) || false,
  };
}
/** Decode the conversation tree without dropping alternative branches or inventing missing timestamps. */
export function conversationMessages(data: Record<string, unknown>, conversationId: string): HistoryMessage[] {
  const mapping = requiredRecord(data.mapping, "conversation mapping"),
    active = new Set<string>();
  let nodeId = optionalString(data.current_node);
  while (nodeId && !active.has(nodeId)) {
    active.add(nodeId);
    nodeId = optionalString(optionalRecord(mapping[nodeId])?.parent);
  }
  const result: HistoryMessage[] = [];
  for (const [key, nodeValue] of Object.entries(mapping)) {
    const node = requiredRecord(nodeValue, "conversation node"),
      message = optionalRecord(node.message);
    if (!message) continue;
    const author = requiredRecord(message.author, "message author"),
      content = requiredRecord(message.content, "message content");
    const text: string[] = [],
      attachments: Attachment[] = [];
    const metadata = optionalRecord(message.metadata);
    const refs = Array.isArray(metadata?.attachments) ? metadata.attachments : [];
    for (const value of refs) {
      const ref = optionalRecord(value);
      if (!ref) continue;
      const fileId = optionalString(ref.id) || null;
      attachments.push({
        index: attachments.length,
        id: fileId,
        name: optionalString(ref.name) || "attachment",
        mimeType: optionalString(ref.mimeType) || optionalString(ref.mime_type) || "application/octet-stream",
        available: !!fileId,
      });
    }
    for (const part of Array.isArray(content.parts) ? content.parts : []) {
      if (typeof part === "string") {
        text.push(part);
        continue;
      }
      const item = optionalRecord(part);
      if (!item) continue;
      if (typeof item.text === "string") text.push(item.text);
      const pointer = optionalString(item.asset_pointer);
      if (pointer) {
        const fileId = pointer.startsWith("file-service://") ? pointer.slice("file-service://".length) : null;
        if (!attachments.some((a) => a.id && a.id === fileId))
          attachments.push({
            index: attachments.length,
            id: fileId,
            name: "image",
            mimeType: "image/*",
            available: !!fileId,
          });
      }
    }
    if (typeof content.text === "string") text.push(content.text);
    result.push({
      id: requiredString(message.id, "message ID"),
      conversationId,
      role: requiredString(author.role, "message role"),
      text: text.join("\n"),
      createdAt: date(message.create_time),
      updatedAt: date(message.update_time),
      parentId: optionalString(node.parent) || null,
      active: active.has(key),
      attachments,
    });
  }
  return result.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
export const chatgptHandlers: Record<string, ProviderRuntimeHandler<ChatGPTContext>> = {
  async get_profile(_input, context) {
    const result = await context.read(
      "conversations?offset=0&limit=1&order=updated&is_archived=false&hide_snorlax=false",
    );
    if (!Array.isArray(result.data.items))
      throw new ProviderRequestError(502, "ChatGPT conversation list format changed.");
    return { accountId: result.accountId, displayName: "ChatGPT browser account" };
  },
  async list_conversations(input, context) {
    const limit = count(input, 100),
      cursor = optionalString(input.cursor) || "0";
    if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))
      throw new ProviderRequestError(400, "Invalid conversation cursor.");
    const params = new URLSearchParams({
      offset: cursor,
      limit: String(limit),
      order: "updated",
      hide_snorlax: "false",
      is_archived: String(optionalBoolean(input.archived) || false),
    });
    const data = await request(context, `conversations?${params}`);
    if (!Array.isArray(data.items)) throw new ProviderRequestError(502, "ChatGPT conversation list format changed.");
    const next = Number(cursor) + data.items.length,
      total = optionalNumber(data.total);
    return {
      conversations: data.items.map((item) => conversationSummary(requiredRecord(item, "conversation"))),
      nextCursor:
        data.items.length && (total === undefined ? data.items.length === limit : next < total) ? String(next) : null,
    };
  },
  async get_conversation(input, context) {
    const conversationId = id(input.conversationId);
    return conversationSummary(await request(context, `conversation/${conversationId}`), conversationId);
  },
  async list_messages(input, context) {
    const conversationId = id(input.conversationId),
      limit = count(input, 200);
    const data = await request(context, `conversation/${conversationId}`),
      messages = conversationMessages(data, conversationId);
    const cursor = optionalString(input.cursor);
    const remaining = cursor === undefined ? messages : messages.filter((message) => message.id > cursor);
    return {
      messages: remaining.slice(0, limit),
      nextCursor: remaining.length > limit ? remaining[limit - 1]!.id : null,
    };
  },
  async export_messages(input, context) {
    if (!context.transitFiles) throw new ProviderRequestError(503, "Temporary file service is unavailable.");
    const page = await chatgptHandlers.list_messages!(input, context);
    return context.transitFiles.create(new File([JSON.stringify(page)], "messages.json", { type: "application/json" }));
  },
  async download_attachment(input, context) {
    if (!context.transitFiles) throw new ProviderRequestError(503, "Temporary file service is unavailable.");
    const conversationId = id(input.conversationId),
      data = await request(context, `conversation/${conversationId}`);
    const message = conversationMessages(data, conversationId).find(
      (m) => m.id === requiredString(input.messageId, "messageId"),
    );
    const index = optionalInteger(input.index),
      attachment = index !== undefined && index >= 0 ? message?.attachments[index] : undefined;
    if (!attachment?.id) throw new ProviderRequestError(404, "ChatGPT attachment has no downloadable file reference.");
    const result = await context.read(
      `files/download/${encodeURIComponent(attachment.id.replaceAll("#", "*"))}?conversation_id=${encodeURIComponent(conversationId)}`,
    );
    const url = assertPublicHttpUrl(requiredString(result.data.download_url, "download URL"), {
      fieldName: "download URL",
      createError: (message) => new ProviderRequestError(400, message),
    });
    const response = context.downloadFile
      ? await context.downloadFile(url, result.accountId)
      : await providerFetch(url, { signal: context.signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProviderRequestError(response.status, "ChatGPT attachment download failed.");
    }
    const blob = await response.blob();
    return context.transitFiles.create(new File([blob], attachment.name, { type: blob.type || attachment.mimeType }));
  },
};
