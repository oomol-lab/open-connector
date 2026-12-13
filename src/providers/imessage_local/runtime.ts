import type { ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ImsgContext } from "./process.ts";

import { z } from "zod";
import { ProviderRequestError } from "../provider-runtime.ts";
import { attachmentMetadata, downloadAttachment } from "./attachments.ts";
import { chatDetails, databaseIdentity, messageRowId, messageAttachments, messageSourceFields } from "./database.ts";
import { imsgError, parseImsgRequest, runImsg } from "./process.ts";

const source = { source: "configured_local_messages_database" };
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const timestamp = z.string().datetime({ offset: true });
const chatSchema = z.object({
  id,
  name: z.string(),
  identifier: z.string(),
  service: z.string(),
  last_message_at: timestamp,
});
const attachmentSchema = z.object({
  transfer_name: z.string(),
  uti: z.string(),
  mime_type: z.string(),
  total_bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  is_sticker: z.boolean(),
  missing: z.boolean(),
});
const messageSchema = z.object({
  id,
  chat_id: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  guid: z.string(),
  reply_to_guid: z.string().optional(),
  sender: z.string(),
  is_from_me: z.boolean(),
  text: z.string(),
  created_at: timestamp,
  attachments: z.array(attachmentSchema),
  reactions: z
    .array(
      z.object({
        id,
        type: z.string(),
        emoji: z.string(),
        sender: z.string(),
        is_from_me: z.boolean(),
        created_at: timestamp,
      }),
    )
    .default([]),
  chat_name: z.string().optional(),
  chat_identifier: z.string().optional(),
  edited_at: timestamp.optional(),
  unsent_at: timestamp.optional(),
  balloon_bundle_id: z.string().optional(),
  is_reaction: z.boolean().optional(),
  reaction_type: z.string().optional(),
  reaction_emoji: z.string().optional(),
  is_reaction_add: z.boolean().optional(),
  reacted_to_guid: z.string().optional(),
  url_preview: z.object({ id, guid: z.string(), balloon_bundle_id: z.string(), created_at: timestamp }).optional(),
});

/** Empty stdout is a valid empty JSONL result; malformed rows fail the whole read. */
function decodeRows<T>(output: string, schema: z.ZodType<T>, limit: number): T[] {
  try {
    const lines = output.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length > limit) throw imsgError("malformed_output");
    return lines.map((line) => schema.parse(JSON.parse(line)));
  } catch {
    throw imsgError("malformed_output");
  }
}

async function checkVersion(context: ImsgContext): Promise<string> {
  const version = (await runImsg({ command: "version" }, context)).trim();
  if (version !== "0.19.0") throw imsgError("unsupported_version");
  return version;
}

type Message = z.infer<typeof messageSchema>;
const exactMessage = z
  .object({
    chatId: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    messageId: z.string().min(1).max(256),
  })
  .strict();

async function publicMessage(
  message: Message,
  context: ImsgContext,
  chat: { name: string; participants: string[] } | undefined,
  includeAttachments = true,
): Promise<Record<string, unknown>> {
  const { attachments: _attachments, ...rest } = message;
  const attachments = includeAttachments
    ? message.unsent_at || !message.attachments.length
      ? []
      : await Promise.all(
          messageAttachments(context, message.chat_id, message.guid).map((row) => attachmentMetadata(row, context)),
        )
    : undefined;
  let event: { type: string; state: string; direction?: string } | undefined;
  if (!message.text.trim() && !message.attachments.length && !message.is_reaction) {
    const fields = messageSourceFields(context, message.chat_id, message.guid);
    // Legacy location-sharing tags documented by imessage-exporter Message.shared_location_kind.
    if (
      fields.item_type === "4" &&
      fields.group_action_type === "0" &&
      ["0", "1"].includes(String(fields.share_status))
    ) {
      event = {
        type: "location_sharing",
        state: fields.share_status === "1" ? "stopped" : "started",
        direction:
          fields.share_direction === "1" ? "incoming" : fields.share_direction === "0" ? "outgoing" : undefined,
      };
    }
  }
  return {
    ...rest,
    chat_name: chat?.name.trim() || rest.chat_name,
    chat_participants: chat?.participants,
    attachments,
    event,
  };
}

async function pageAfter(
  context: ImsgContext,
  after: number,
  limit: number,
  chatId?: number,
): Promise<{ messages: Message[]; next_rowid: number; has_more: boolean }> {
  const output = await runImsg({ command: "page", after, limit, chatId }, context);
  try {
    const envelope = z
      .object({
        id: z.literal(1),
        result: z.object({
          messages: z.array(messageSchema).max(limit),
          next_rowid: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
          has_more: z.boolean(),
        }),
      })
      .parse(JSON.parse(output));
    const result = envelope.result;
    if (
      result.next_rowid < after ||
      (result.has_more && result.next_rowid <= after) ||
      result.messages.some(
        (m) => m.id <= after || m.id > result.next_rowid || (chatId !== undefined && m.chat_id !== chatId),
      )
    )
      throw imsgError("malformed_output");
    return result;
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new ProviderRequestError(502, "imsg returned an unexpected response schema.", {
        reason: "malformed_output",
        fields: error.issues.map((issue) => ({ path: issue.path.join("."), code: issue.code })),
      });
    }
    throw imsgError("malformed_output");
  }
}

export const imessageLocalHandlers: Record<string, ProviderRuntimeHandler<ImsgContext>> = {
  async get_status(input, context) {
    if (!z.object({}).strict().safeParse(input).success) throw imsgError("invalid_input");
    const result = {
      ...source,
      platform: context.platform,
      databaseConfigured: Boolean(context.databasePath),
      installed: false,
      version: null as string | null,
      databaseId: null as string | null,
      databaseReadable: false,
      hasChats: null as boolean | null,
      ready: false,
      reason: null as string | null,
      guidance: null as string | null,
      hostProcessId: process.pid,
    };
    try {
      const version = (await runImsg({ command: "version" }, context)).trim();
      result.installed = true;
      // Never echo arbitrary process output as a version.
      if (version !== "0.19.0") throw imsgError("unsupported_version");
      result.version = version;
      const chats = decodeRows(await runImsg({ command: "chats", limit: 1 }, context), chatSchema, 1);
      result.databaseReadable = true;
      result.databaseId = await databaseIdentity(context);
      result.hasChats = chats.length > 0;
      result.ready = true;
    } catch (error) {
      if (!(error instanceof ProviderRequestError)) throw imsgError("process_failed");
      const reason = (error.details as { reason: string }).reason;
      if (reason === "cancelled") throw error;
      result.reason = reason;
      result.guidance = error.message;
    }
    return result;
  },
  async list_chats(input, context) {
    const request = parseImsgRequest({ ...input, command: "chats" });
    if ("command" in input || request.command !== "chats") throw imsgError("invalid_input");
    await checkVersion(context);
    const chats = decodeRows(await runImsg(request, context), chatSchema, request.limit);
    return {
      ...source,
      chats,
      limit: request.limit,
      limitReached: chats.length === request.limit,
      completeness: "unknown",
    };
  },
  async read_messages(input, context) {
    const request = parseImsgRequest({ ...input, command: "history" });
    if ("command" in input || request.command !== "history") throw imsgError("invalid_input");
    await checkVersion(context);
    const rows = decodeRows(await runImsg(request, context), messageSchema, request.limit);
    if (rows.some((row) => row.chat_id !== request.chatId)) throw imsgError("malformed_output");
    const chats = chatDetails(
      context,
      rows.map((m) => m.chat_id),
    );
    const messages = await Promise.all(
      rows.map((row) => publicMessage(row, context, chats.get(row.chat_id), request.attachments)),
    );
    return {
      ...source,
      messages,
      limit: request.limit,
      filterScope: "filters_before_limit",
      completeness: "unknown",
    };
  },
  async list_messages(input, context) {
    const parsed = z
      .object({
        chatId: id.optional(),
        limit: z.number().int().min(1).max(500).default(50),
        cursor: z.string().max(2048).optional(),
      })
      .strict()
      .safeParse(input);
    if (!parsed.success) throw imsgError("invalid_input");
    const request = parsed.data;
    await checkVersion(context);
    const databaseId = await databaseIdentity(context);
    let after = 0;
    if (request.cursor) {
      try {
        const cursor = z
          .object({
            databaseId: z.string(),
            after: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
            chatId: id.nullable(),
          })
          .strict()
          .parse(JSON.parse(Buffer.from(request.cursor, "base64url").toString("utf8")));
        if (cursor.databaseId !== databaseId || cursor.chatId !== (request.chatId ?? null))
          throw new ProviderRequestError(409, "History cursor belongs to another database or chat; start a new scan.");
        after = cursor.after;
      } catch (error) {
        if (error instanceof ProviderRequestError) throw error;
        throw imsgError("invalid_input");
      }
    }
    const page = await pageAfter(context, after, request.limit, request.chatId);
    const chats = chatDetails(
      context,
      page.messages.map((m) => m.chat_id),
    );
    if ((await databaseIdentity(context)) !== databaseId)
      throw new ProviderRequestError(409, "Messages database changed during the read.");
    return {
      ...source,
      databaseId,
      messages: await Promise.all(page.messages.map((m) => publicMessage(m, context, chats.get(m.chat_id)))),
      hasMore: page.has_more,
      nextCursor: Buffer.from(
        JSON.stringify({ databaseId, after: page.next_rowid, chatId: request.chatId ?? null }),
      ).toString("base64url"),
      completeness: "locally_stored_only",
    };
  },
  async get_message(input, context) {
    const parsed = exactMessage.safeParse(input);
    if (!parsed.success) throw imsgError("invalid_input");
    await checkVersion(context);
    const { chatId, messageId } = parsed.data;
    const row = messageRowId(context, chatId, messageId);
    const page = await pageAfter(context, row - 1, 1, chatId || undefined);
    const message = page.messages.find((m) => m.guid === messageId && m.chat_id === chatId);
    return {
      ...source,
      chatId,
      messageId,
      message: message ? await publicMessage(message, context, chatDetails(context, [chatId]).get(chatId)) : null,
      sourceFields: messageSourceFields(context, chatId, messageId),
      reason: message ? null : "source_row_not_emitted_by_reader",
    };
  },
  async download_attachment(input, context) {
    const parsed = exactMessage
      .extend({
        attachmentId: z
          .string()
          .regex(/^[1-9][0-9]*$/)
          .max(20),
        representation: z.enum(["original", "png"]).default("original"),
      })
      .safeParse(input);
    if (!parsed.success) throw imsgError("invalid_input");
    const { chatId, messageId, attachmentId, representation } = parsed.data;
    messageRowId(context, chatId, messageId);
    const fields = messageSourceFields(context, chatId, messageId);
    if (BigInt(String(fields.date_retracted ?? 0)) > 0n)
      throw new ProviderRequestError(410, "This message was unsent; its attachment is unavailable.");
    const attachment = messageAttachments(context, chatId, messageId).find(
      (row) => String(row.attachmentId) === attachmentId,
    );
    if (!attachment) throw new ProviderRequestError(404, "Attachment does not belong to this message.");
    return downloadAttachment(attachment, context, representation);
  },
};
