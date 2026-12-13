import type { TransitFileWriter } from "../../core/types.ts";
import type { ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ConnectionState, WASocket } from "@whiskeysockets/baileys";

import makeWASocket, {
  Browsers,
  DisconnectReason,
  generateMessageIDV2,
  jidNormalizedUser,
  proto,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import { openAsBlob } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import pino from "pino";
import { z } from "zod";
import { sha256Hex } from "../../core/aws-sigv4.ts";
import { providerFetch, providerInputError, ProviderRequestError, runProviderRequest } from "../provider-runtime.ts";
import { requestOlderHistory } from "./history.ts";
import { MediaUnavailableError, recoverMedia } from "./media.ts";
import { senderNames } from "./names.ts";
import { WhatsappStore } from "./store.ts";

export interface WhatsappBaileysLocalContext {
  signal?: AbortSignal;
  transitFiles?: TransitFileWriter;
}

interface BaileysSession {
  socket?: WASocket;
  auth: Awaited<ReturnType<typeof useMultiFileAuthState>>;
  store?: WhatsappStore;
  status: string;
  qrCode: string | null;
  lastError: string | null;
  halted?: boolean;
  reconnectTimer?: ReturnType<typeof setTimeout>;
}

const pageLimit = z.number().int().min(1).max(200).default(100);
const chatQuery = z.object({ limit: pageLimit, cursor: z.string().optional() }).strict();
const messageQuery = z.object({ chatId: z.string().min(1), limit: pageLimit, cursor: z.string().optional() }).strict();
const changeQuery = z
  .object({ after: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0), limit: pageLimit })
  .strict();
const messageKeyQuery = z
  .object({ chatId: z.string().min(1), messageId: z.string().min(1), fromMe: z.boolean().optional() })
  .strict();
let currentSession: BaileysSession | undefined;
let startPromise: Promise<BaileysSession> | undefined;

export const whatsappBaileysLocalActionHandlers: Record<string, ProviderRuntimeHandler<WhatsappBaileysLocalContext>> = {
  async get_status() {
    // The pairing code is a login secret. Only the local terminal helper needs it.
    const status = await getWhatsappBaileysStatus();
    return { ...status, qrCode: null };
  },
  async list_message_names() {
    const session = await requireStore();
    const socket = session.socket;
    const store = session.store!;
    const online = session.status === "authenticated" && socket;
    const directory = online ? Object.values(await socket.groupFetchAllParticipating()) : [];
    const groups = directory.filter((g) => g.subject?.trim()).map((g) => ({ id: g.id, name: g.subject }));
    store.updateGroupTitles(groups);
    const observed = store.senderLabels();
    const lids = [...new Set(observed.map((s) => s.id).filter((id) => id.endsWith("@lid")))];
    const aliases = online && lids.length ? await socket.signalRepository.lidMapping.getPNsForLIDs(lids) : [];
    return {
      groups,
      senders: senderNames(
        observed,
        store.contactLabels(),
        directory.flatMap((g) => g.participants || []),
        aliases || [],
      ),
    };
  },
  async list_chats(input) {
    const parsed = chatQuery.safeParse(input);
    if (!parsed.success) throw providerInputError("Invalid WhatsApp chat query.");
    const session = await requireStore();
    return session.store!.listChats(parsed.data.limit, parsed.data.cursor);
  },
  async list_messages(input) {
    const parsed = messageQuery.safeParse(input);
    if (!parsed.success) throw providerInputError("Invalid WhatsApp message query.");
    const session = await requireStore();
    return session.store!.listMessages(parsed.data.chatId, parsed.data.limit, parsed.data.cursor);
  },
  async get_message(input) {
    const parsed = messageKeyQuery.safeParse(input);
    if (!parsed.success) throw providerInputError("Invalid WhatsApp message reference.");
    const session = await requireStore();
    const { chatId, messageId, fromMe } = parsed.data;
    return { message: session.store!.getMessage(chatId, messageId, fromMe) };
  },
  async list_changes(input) {
    const parsed = changeQuery.safeParse(input);
    if (!parsed.success) throw providerInputError("Invalid WhatsApp change cursor.");
    const session = await requireStore();
    return session.store!.listChanges(parsed.data.after, parsed.data.limit);
  },
  async download_attachment(input, context) {
    const parsed = messageKeyQuery.safeParse(input);
    if (!parsed.success) throw providerInputError("Invalid WhatsApp media reference.");
    if (!context.transitFiles) throw new ProviderRequestError(503, "Temporary file storage is unavailable.");
    const session = await requireStore();
    const store = session.store!;
    const { chatId, messageId, fromMe } = parsed.data;
    const message = store.getMessage(chatId, messageId, fromMe);
    if (!message?.media) throw new ProviderRequestError(404, "This retained message has no media attachment.");
    const key = { remoteJid: chatId, id: messageId, fromMe: message.fromMe };
    const payload = store.getPayload(key);
    if (!payload) {
      store.updateMedia(key, {
        status: "missing_payload",
        error: "The retained projection lacks original media details; automatic phone recovery is disabled.",
      });
      return { status: "missing_payload", message: store.getMessage(chatId, messageId, message.fromMe) };
    }
    let recovered: Awaited<ReturnType<typeof recoverMedia>>;
    try {
      const directory = join(
        process.env.OOMOL_CONNECT_DATA_DIR ?? join(process.cwd(), "data"),
        "whatsapp-baileys",
        "media",
        sha256Hex(store.account),
      );
      recovered = await runProviderRequest(
        { signal: context.signal, label: "WhatsApp media", timeoutMs: 90_000 },
        (signal) =>
          recoverMedia({
            message: payload,
            directory,
            fetcher: providerFetch,
            signal,
          }),
      );
    } catch (error) {
      const unavailable = error instanceof MediaUnavailableError;
      const status = unavailable ? "unavailable" : "retry_pending";
      store.updateMedia(key, {
        status,
        error:
          error instanceof ProviderRequestError
            ? error.message.replace(/https?:\/\/\S+/g, "[media URL]").slice(0, 300)
            : "Media retrieval failed; retry remains pending.",
      });
      return { status, message: store.getMessage(chatId, messageId, message.fromMe) };
    }
    store.updateMedia(key, {
      status: "downloaded",
      sha256: recovered.sha256,
      sizeBytes: recovered.sizeBytes,
      fileName: recovered.name,
      mimeType: recovered.mimeType,
      error: null,
    });
    const blob = await openAsBlob(recovered.path, { type: recovered.mimeType });
    const file = await context.transitFiles.create(new File([blob], recovered.name, { type: recovered.mimeType }));
    return { status: "downloaded", file, message: store.getMessage(chatId, messageId, message.fromMe) };
  },
  async request_history(input) {
    const parsed = z
      .object({ chatId: z.string().min(1) })
      .strict()
      .safeParse(input);
    if (!parsed.success) throw providerInputError("Specify the WhatsApp chat to retry.");
    const session = await requireStore();
    if (session.status !== "authenticated")
      throw new ProviderRequestError(503, "WhatsApp must be connected to request older history.");
    const store = session.store!;
    const anchor = store.oldest(parsed.data.chatId);
    if (!anchor) throw providerInputError("This chat has no retained message to anchor a history request.");
    const pending = store.pendingHistory();
    if (pending) {
      if (Date.now() - pending.requestedAt < 120_000)
        throw new ProviderRequestError(409, "A phone history request is still pending.");
      store.finishHistory(
        pending.requestId,
        "no_response",
        "The previous phone history request did not return a batch.",
      );
    }
    const request = { ...anchor, requestId: generateMessageIDV2(store.account), requestedAt: Date.now() };
    store.startHistory(request);
    try {
      await requestOlderHistory(session.socket!, request);
    } catch (error) {
      store.finishHistory(request.requestId, "failed", "The explicit phone history request failed.");
      throw error;
    }
    return { queued: true, chatId: parsed.data.chatId };
  },
};

/** Authentication survives independently of the durable message history. */
export async function getWhatsappBaileysStatus(): Promise<Record<string, unknown>> {
  try {
    const session = await ensureSession();
    return {
      status: session.status,
      registered: session.status === "authenticated" || session.auth.state.creds.registered,
      userId: session.auth.state.creds.me?.id ?? null,
      userName: session.auth.state.creds.me?.name ?? null,
      qrCode: session.qrCode,
      ...(session.store?.counts() ?? { chatCount: 0, messageCount: 0, historyStates: {} }),
      durableHistory: Boolean(session.store),
      historyRunning: false,
      completeness: "unknown",
      lastError: session.lastError,
    };
  } catch {
    return {
      status: "error",
      registered: false,
      userId: null,
      userName: null,
      qrCode: null,
      chatCount: 0,
      messageCount: 0,
      durableHistory: false,
      historyRunning: false,
      completeness: "unknown",
      lastError: "Could not open the local WhatsApp session or history store.",
    };
  }
}

async function requireStore(): Promise<BaileysSession> {
  const session = await ensureSession();
  if (!session.store)
    throw new ProviderRequestError(
      503,
      "The existing WhatsApp login has no account identity. Use the manual login helper only when pairing is intended.",
    );
  return session;
}

async function ensureSession(): Promise<BaileysSession> {
  if (currentSession) return currentSession;
  startPromise ??= createSession().finally(() => {
    startPromise = undefined;
  });
  return startPromise;
}

async function createSession(): Promise<BaileysSession> {
  const directory = join(process.env.OOMOL_CONNECT_DATA_DIR ?? join(process.cwd(), "data"), "whatsapp-baileys");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const auth = await useMultiFileAuthState(join(directory, "auth"));
  const session: BaileysSession = { auth, status: "starting", qrCode: null, lastError: null };
  const account = auth.state.creds.me?.id;
  if (account)
    session.store = new WhatsappStore(
      join(directory, "history.sqlite"),
      jidNormalizedUser(account),
      auth.state.creds.me?.lid,
    );
  currentSession = session;
  connectSocket(session);
  return session;
}

function connectSocket(session: BaileysSession): void {
  const socket = makeWASocket({
    // Match the WhatsApp Web revision shipped by Baileys v7.0.0; rc14 bundles an older revision.
    version: [2, 3000, 1056491763],
    auth: session.auth.state,
    // Desktop sub-platforms currently fail the WhatsApp handshake (upstream issue 2677).
    // Keep the working linked-device identity and retain any history WhatsApp delivers.
    browser: Browsers.macOS("OpenConnector"),
    logger: pino({ level: "silent" }),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => true,
    getMessage: async (key) => session.store?.getPayload(key)?.message ?? undefined,
  });
  session.socket = socket;
  session.status = "connecting";
  socket.ev.on("creds.update", session.auth.saveCreds);
  socket.ev.on("connection.update", (update) => handleConnectionUpdate(session, socket, update));
  const persist = (work: () => void): void => {
    if (session.socket !== socket) return;
    try {
      if (!session.store) throw new Error("Source account identity is not available yet.");
      work();
    } catch {
      session.halted = true;
      session.lastError = "WhatsApp history could not be persisted. History retrieval stopped.";
      socket.end(new Error(session.lastError));
    }
  };
  socket.ev.on("messaging-history.set", (update) =>
    persist(() => {
      session.store?.saveChats(update.chats);
      session.store?.saveContacts(update.contacts);
      session.store?.saveMessages(update.messages);
      if (update.syncType === proto.HistorySync.HistorySyncType.ON_DEMAND)
        session.store?.receiveHistory(
          update.peerDataRequestSessionId,
          update.chats.flatMap((chat) => (chat.id ? [chat.id] : [])),
        );
    }),
  );
  socket.ev.on("chats.upsert", (chats) => persist(() => session.store?.saveChats(chats)));
  socket.ev.on("chats.update", (chats) => persist(() => session.store?.saveChats(chats)));
  socket.ev.on("contacts.upsert", (contacts) => persist(() => session.store?.saveContacts(contacts)));
  socket.ev.on("contacts.update", (contacts) => persist(() => session.store?.saveContacts(contacts)));
  socket.ev.on("messages.upsert", ({ messages }) => persist(() => session.store?.saveMessages(messages)));
  socket.ev.on("messages.update", (updates) => persist(() => session.store?.applyUpdates(updates)));
  socket.ev.on("messages.delete", (update) =>
    persist(() => {
      if ("keys" in update) session.store?.markDeleted(update.keys);
      else session.store?.markChatDeleted(update.jid);
    }),
  );
}

function handleConnectionUpdate(session: BaileysSession, socket: WASocket, update: Partial<ConnectionState>): void {
  if (session.socket !== socket) return;
  if (update.qr) {
    session.qrCode = update.qr;
    session.status = "qr_pending";
  }
  if (update.connection === "open") {
    if (session.store && socket.user?.id && session.store.account !== jidNormalizedUser(socket.user.id)) {
      session.halted = true;
      session.status = "error";
      session.lastError = "The connected WhatsApp account differs from the open history store.";
      socket.end(new Error(session.lastError));
      return;
    }
    session.status = "authenticated";
    session.qrCode = null;
    session.lastError = null;
    if (!session.store && socket.user?.id) {
      const directory = join(process.env.OOMOL_CONNECT_DATA_DIR ?? join(process.cwd(), "data"), "whatsapp-baileys");
      session.store = new WhatsappStore(
        join(directory, "history.sqlite"),
        jidNormalizedUser(socket.user.id),
        session.auth.state.creds.me?.lid,
      );
    }
  }
  if (update.connection !== "close") return;
  session.socket = undefined;
  if (session.halted) {
    session.status = "error";
    return;
  }
  const error = update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined;
  const loggedOut = error?.output?.statusCode === DisconnectReason.loggedOut;
  session.status = loggedOut ? "logged_out" : "disconnected";
  session.lastError = loggedOut
    ? "WhatsApp logged out this linked device. Retained history is still readable."
    : `WhatsApp disconnected (${error?.output?.statusCode ?? "unknown"}); reconnecting with the existing login.`;
  if (!loggedOut && !session.reconnectTimer) {
    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = undefined;
      connectSocket(session);
    }, 5_000);
    session.reconnectTimer.unref();
  }
}
