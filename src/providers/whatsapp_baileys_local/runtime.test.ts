import type { SocketConfig } from "@whiskeysockets/baileys";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  makeSocket: vi.fn(),
  auth: vi.fn(),
}));
vi.mock("@whiskeysockets/baileys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@whiskeysockets/baileys")>()),
  default: mocks.makeSocket,
  useMultiFileAuthState: mocks.auth,
}));

const directories: string[] = [];
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
  mocks.makeSocket.mockReset();
  mocks.auth.mockReset();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

it("persists received history and serves all read actions while the socket is offline", async () => {
  const directory = mkdtempSync(join(tmpdir(), "whatsapp-runtime-"));
  directories.push(directory);
  vi.stubEnv("OOMOL_CONNECT_DATA_DIR", directory);
  const listeners: Record<string, (payload: never) => void> = {};
  const socket = {
    user: { id: "15550000001:29@s.whatsapp.net" },
    ev: {
      on: (name: string, callback: (payload: never) => void) => {
        listeners[name] = callback;
      },
    },
    groupFetchAllParticipating: vi.fn().mockResolvedValue({ room: { id: "room@g.us", subject: "Workshop" } }),
    end: vi.fn(),
    relayMessage: vi.fn(),
  };
  mocks.makeSocket.mockReturnValue(socket);
  mocks.auth.mockResolvedValue({ state: { creds: { registered: true, me: socket.user } }, saveCreds: vi.fn() });
  const { getWhatsappBaileysStatus, whatsappBaileysLocalActionHandlers: handlers } = await import("./runtime.ts");
  expect(await getWhatsappBaileysStatus()).toMatchObject({ registered: true, durableHistory: true, messageCount: 0 });
  const options = mocks.makeSocket.mock.calls[0]![0] as SocketConfig;
  expect(options.browser[1]).toBe("OpenConnector");
  expect(options.shouldSyncHistoryMessage({ syncType: 2 })).toBe(true);
  expect(options.markOnlineOnConnect).toBe(false);
  expect(options.syncFullHistory).toBe(false);
  listeners["connection.update"]!({ qr: "synthetic-pairing-code" } as never);
  expect(await getWhatsappBaileysStatus()).toMatchObject({ qrCode: "synthetic-pairing-code" });
  expect(await handlers.get_status!({}, {})).toMatchObject({ qrCode: null });
  listeners["connection.update"]!({ connection: "open" } as never);
  listeners["contacts.upsert"]!([{ id: "42@lid", name: "Saved contact" }] as never);
  listeners["contacts.update"]!([{ id: "42@lid", name: "Updated contact" }] as never);
  expect(await handlers.get_status!({}, {})).toMatchObject({ chatCount: 0 });
  expect(await handlers.list_chats!({}, {})).toMatchObject({ chats: [], nextCursor: null });
  listeners["chats.upsert"]!([{ id: "room@g.us" }] as never);
  expect(await handlers.list_message_names!({}, {})).toEqual({
    senders: [],
    groups: [{ id: "room@g.us", name: "Workshop" }],
  });
  expect(await handlers.list_chats!({}, {})).toMatchObject({ chats: [{ id: "room@g.us", name: "Workshop" }] });
  const source = {
    key: { remoteJid: "chat@g.us", id: "exact", fromMe: false },
    messageTimestamp: 1500000000,
    message: { conversation: "Original text" },
  };
  listeners["messages.upsert"]!({ messages: [source] } as never);
  const result = await handlers.get_message!({ chatId: "chat@g.us", messageId: "exact" }, {});
  expect(result).toMatchObject({ message: { text: "Original text" } });
  expect(await options.getMessage(source.key)).toMatchObject({ conversation: "Original text" });
  expect(await handlers.list_changes!({ after: 0, limit: 200 }, {})).toMatchObject({
    messages: [{ id: "exact" }],
    hasMore: false,
  });
  expect(await handlers.list_messages!({ chatId: "chat@g.us" }, {})).toMatchObject({
    messages: [{ id: "exact" }],
    nextCursor: null,
  });
  await expect(handlers.list_messages!({ chatId: "chat@g.us", limit: 201 }, {})).rejects.toThrow(/Invalid/);
  expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
  expect(socket.relayMessage).not.toHaveBeenCalled();
  expect(socket.end).not.toHaveBeenCalled();
});

it("keeps account mismatches stopped and reports a valid session independently of the saved registration flag", async () => {
  vi.useFakeTimers();
  const directory = mkdtempSync(join(tmpdir(), "whatsapp-account-"));
  directories.push(directory);
  vi.stubEnv("OOMOL_CONNECT_DATA_DIR", directory);
  const listeners: Record<string, (payload: never) => void> = {};
  const socket = {
    user: { id: "15550000001:29@s.whatsapp.net" },
    ev: {
      on: (name: string, callback: (payload: never) => void) => {
        listeners[name] = callback;
      },
    },
    end: vi.fn(),
    relayMessage: vi.fn(),
  };
  mocks.makeSocket.mockReturnValue(socket);
  mocks.auth.mockResolvedValue({ state: { creds: { registered: false, me: { ...socket.user } } }, saveCreds: vi.fn() });
  const { getWhatsappBaileysStatus } = await import("./runtime.ts");
  await getWhatsappBaileysStatus();
  listeners["connection.update"]!({ connection: "open" } as never);
  expect(await getWhatsappBaileysStatus()).toMatchObject({ status: "authenticated", registered: true });
  socket.user.id = "15550000009:29@s.whatsapp.net";
  listeners["connection.update"]!({ connection: "open" } as never);
  expect(socket.end).toHaveBeenCalledOnce();
  listeners["connection.update"]!({ connection: "close" } as never);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await getWhatsappBaileysStatus()).toMatchObject({
    status: "error",
    historyRunning: false,
    lastError: "The connected WhatsApp account differs from the open history store.",
  });
  expect(mocks.makeSocket).toHaveBeenCalledOnce();
});

it("keeps missing attachments explicit without phone requests or automatic history scans", async () => {
  vi.useFakeTimers();
  const directory = mkdtempSync(join(tmpdir(), "whatsapp-media-retry-"));
  directories.push(directory);
  vi.stubEnv("OOMOL_CONNECT_DATA_DIR", directory);
  const { WhatsappStore } = await import("./store.ts");
  const store = new WhatsappStore(join(directory, "whatsapp-baileys/history.sqlite"), "15550000001@s.whatsapp.net");
  const chatId = "chat@g.us";
  store.importRetained([
    {
      id: "legacy",
      chatId,
      fromMe: false,
      timestamp: 1500000000,
      sender: null,
      senderName: null,
      type: "imageMessage",
      text: "Caption",
      media: { status: "not_downloaded", mimeType: "image/jpeg", fileName: null },
    },
  ]);
  store.saveMessages([
    {
      key: { remoteJid: chatId, id: "newer", fromMe: false },
      messageTimestamp: 1500000010,
      message: { conversation: "Newer anchor" },
    },
  ]);
  store.close();
  const listeners: Record<string, (payload: never) => void> = {};
  const socket = {
    user: { id: "15550000001:29@s.whatsapp.net" },
    ev: {
      on: (name: string, callback: (payload: never) => void) => {
        listeners[name] = callback;
      },
    },
    end: vi.fn(),
    relayMessage: vi.fn(async () => "history"),
    requestPlaceholderResend: vi.fn(async () => "resend"),
  };
  mocks.makeSocket.mockReturnValue(socket);
  mocks.auth.mockResolvedValue({ state: { creds: { registered: true, me: socket.user } }, saveCreds: vi.fn() });
  const { getWhatsappBaileysStatus, whatsappBaileysLocalActionHandlers: handlers } = await import("./runtime.ts");
  await getWhatsappBaileysStatus();
  listeners["connection.update"]!({ connection: "open" } as never);
  const context = { transitFiles: { maxBytes: Infinity, create: vi.fn(), read: vi.fn(), delete: vi.fn() } };
  const key = { chatId, messageId: "legacy", fromMe: false };
  expect(await handlers.download_attachment!(key, context)).toMatchObject({ status: "missing_payload" });
  await vi.advanceTimersByTimeAsync(180_000);
  expect(await handlers.download_attachment!(key, context)).toMatchObject({
    status: "missing_payload",
    message: { media: { error: expect.stringContaining("phone recovery is disabled") } },
  });
  expect(await getWhatsappBaileysStatus()).toMatchObject({ historyRunning: false });
  expect(socket.relayMessage).not.toHaveBeenCalled();
  expect(socket.requestPlaceholderResend).not.toHaveBeenCalled();
  expect(context.transitFiles.create).not.toHaveBeenCalled();
  await handlers.request_history!({ chatId }, {});
  expect(socket.relayMessage).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(socket.relayMessage).toHaveBeenCalledOnce();
});
