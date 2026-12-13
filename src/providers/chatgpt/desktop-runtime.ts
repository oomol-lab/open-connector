import type { TransitFileWriter } from "../../core/types.ts";
import type { ProviderRuntimeHandler } from "../provider-executors.ts";
import type { BrowserResult } from "./browser-policy.ts";
import type { HistoryConversation } from "./runtime.ts";

import { optionalBoolean, optionalInteger, optionalNumber, optionalString, requiredRecord } from "../../core/cast.ts";
import { ProviderRequestError, providerInputError, requiredInputString } from "../provider-runtime.ts";
import { desktopSession } from "./desktop-session.ts";
import { DesktopStore } from "./desktop-store.ts";
import { chatgptHandlers, conversationMessages, conversationSummary } from "./runtime.ts";

export interface DesktopContext {
  directory?: string;
  transitFiles?: TransitFileWriter;
  signal?: AbortSignal;
  read?: (path: string) => Promise<BrowserResult>;
  currentAccountId?: () => Promise<string>;
}
function pageLimit(input: Record<string, unknown>, maximum: number): number {
  const limit = input.limit === undefined ? 100 : optionalInteger(input.limit);
  if (limit === undefined || limit < 1 || limit > maximum) throw providerInputError("Invalid ChatGPT page size.");
  return limit;
}
function reader(context: DesktopContext): (path: string) => Promise<BrowserResult> {
  return context.read ?? ((path) => desktopSession.read(path, context.signal));
}
async function refreshConversation(
  id: string,
  context: DesktopContext,
  store: DesktopStore,
): Promise<HistoryConversation> {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw providerInputError("Invalid ChatGPT conversation ID.");
  const result = await reader(context)(`conversation/${id}`);
  const conversation = conversationSummary(result.data, id);
  if (conversation.id !== id) throw new ProviderRequestError(502, "ChatGPT returned a different conversation.");
  store.captureRemote(conversation, conversationMessages(result.data, id), result.accountId);
  return conversation;
}
export const desktopHandlers: Record<string, ProviderRuntimeHandler<DesktopContext>> = {
  async get_profile(_input, context) {
    const store = new DesktopStore(context.directory, true);
    try {
      const result = await reader(context)(
        "conversations?offset=0&limit=1&order=updated&is_archived=false&hide_snorlax=false",
      );
      if (!Array.isArray(result.data.items))
        throw new ProviderRequestError(502, "ChatGPT conversation list format changed.");
      store.bindRemote(result.accountId);
      return store.profile();
    } finally {
      store.close();
    }
  },
  async list_conversations(input, context) {
    const limit = pageLimit(input, 100),
      cursor = optionalString(input.cursor),
      archived = !!optionalBoolean(input.archived);
    const store = new DesktopStore(context.directory, true),
      read = reader(context);
    try {
      const conversations = new Map(store.conversations().map((c) => [c.id, c]));
      const seen = new Set<string>();
      let offset = 0;
      for (;;) {
        const result = await read(
          `conversations?offset=${offset}&limit=100&order=updated&is_archived=${archived}&hide_snorlax=false`,
        );
        if (!Array.isArray(result.data.items))
          throw new ProviderRequestError(502, "ChatGPT conversation list format changed.");
        store.bindRemote(result.accountId);
        const rows = result.data.items.map((item) => ({
          ...conversationSummary(requiredRecord(item, "conversation")),
          archived,
        }));
        if (rows.length && rows.every((row) => seen.has(row.id)))
          throw new ProviderRequestError(502, "ChatGPT conversation pagination did not advance; progress is retained.");
        for (const row of rows) seen.add(row.id);
        let reachedStart = false;
        for (const row of rows) {
          const older = row.updatedAt !== null && Date.parse(row.updatedAt) < store.captureStart();
          if (!older || conversations.has(row.id)) conversations.set(row.id, row);
          if (older) reachedStart = true;
        }
        // The API is ordered by update time. Older message bodies are never backfilled.
        const total = optionalNumber(result.data.total);
        const hasMore = total === undefined ? rows.length === 100 : offset + rows.length < total;
        if (reachedStart || rows.length === 0 || !hasMore) break;
        offset += rows.length;
      }
      store.listed();
      const remaining = [...conversations.values()]
        .filter((c) => c.archived === archived && (!cursor || c.id > cursor))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return {
        conversations: remaining.slice(0, limit),
        nextCursor: remaining.length > limit ? remaining[limit - 1]!.id : null,
      };
    } finally {
      store.close();
    }
  },
  async get_conversation(input, context) {
    const store = new DesktopStore(context.directory, true);
    try {
      return await refreshConversation(requiredInputString(input.conversationId, "conversationId"), context, store);
    } finally {
      store.close();
    }
  },
  async list_messages(input, context) {
    const id = requiredInputString(input.conversationId, "conversationId"),
      limit = pageLimit(input, 200),
      cursor = optionalString(input.cursor),
      sourceUpdatedAt = optionalString(input.sourceUpdatedAt);
    const store = new DesktopStore(context.directory, true);
    try {
      const capturedRevision = !cursor && sourceUpdatedAt ? store.capturedRevisionAt(id, sourceUpdatedAt) : undefined;
      if (cursor || capturedRevision !== undefined) {
        const identity = await (context.currentAccountId?.() ?? desktopSession.currentAccountId());
        store.verifyRemote(identity);
      } else {
        await refreshConversation(id, context, store);
      }
      return store.messagePage(id, limit, cursor, capturedRevision);
    } finally {
      store.close();
    }
  },
  async export_messages(input, context) {
    if (!context.transitFiles) throw new ProviderRequestError(503, "Temporary file service is unavailable.");
    const page = await desktopHandlers.list_messages!(input, context);
    return context.transitFiles.create(new File([JSON.stringify(page)], "messages.json", { type: "application/json" }));
  },
  async download_attachment(input, context) {
    const store = new DesktopStore(context.directory, true),
      read = reader(context);
    try {
      return await chatgptHandlers.download_attachment!(input, {
        ...context,
        downloadFile: (url, accountId) => desktopSession.downloadFile(url, accountId, context.signal),
        read: async (path) => {
          const result = await read(path);
          store.bindRemote(result.accountId);
          return result;
        },
      });
    } finally {
      store.close();
    }
  },
};
