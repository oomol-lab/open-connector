import type { WAMessage, WASocket } from "@whiskeysockets/baileys";

import { proto } from "@whiskeysockets/baileys";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestOlderHistory } from "./history.ts";
import { normalizeMessage } from "./messages.ts";
import { WhatsappStore } from "./store.ts";

const stores: WhatsappStore[] = [];
const directories: string[] = [];
function fixture(account = "15550000001@s.whatsapp.net"): WhatsappStore {
  const directory = mkdtempSync(join(tmpdir(), "whatsapp-history-"));
  directories.push(directory);
  const store = new WhatsappStore(join(directory, "history.sqlite"), account);
  stores.push(store);
  return store;
}
function message(id: string, timestamp = 1700000000, chatId = "15550000002@s.whatsapp.net"): WAMessage {
  return {
    key: { remoteJid: chatId, id, fromMe: false },
    messageTimestamp: timestamp,
    message: { conversation: `Message ${id}` },
  };
}
afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("durable WhatsApp history", () => {
  it("returns the reaction emoji and target, including the target of a removed reaction", () => {
    for (const emoji of ["👍🏽", ""]) {
      const reactionMessage = { key: { id: "target" }, text: emoji };
      const source = { ...message("reaction"), message: { ephemeralMessage: { message: { reactionMessage } } } };
      expect(normalizeMessage(source)).toMatchObject({
        id: "reaction",
        type: "reactionMessage",
        text: emoji,
        reactionTargetMessageId: "target",
      });
    }
    expect(normalizeMessage(message("ordinary")).reactionTargetMessageId).toBeUndefined();
  });

  it("publishes the details of an already retained reaction once on the existing change feed", () => {
    let store = fixture();
    const source = { ...message("reaction"), message: { reactionMessage: { key: { id: "target" }, text: "❤️" } } };
    store.saveMessages([source]);
    const before = store.listChanges(0, 200).nextAfter;
    const account = store.account;
    const path = join(directories.at(-1)!, "history.sqlite");
    stores.pop()!.close();
    const old = new DatabaseSync(path);
    old.exec(
      "UPDATE messages SET summary=json_set(json_remove(summary,'$.reactionTargetMessageId'),'$.text','') WHERE message_id='reaction'",
    );
    old.close();
    store = new WhatsappStore(path, account);
    stores.push(store);
    const repaired = store.listChanges(before, 200);
    expect(repaired.messages).toMatchObject([
      { id: "reaction", timestamp: 1700000000, text: "❤️", reactionTargetMessageId: "target" },
    ]);
    expect(store.getMessage(source.key.remoteJid!, "reaction")?.reactionTargetMessageId).toBe("target");
    stores.pop()!.close();
    store = new WhatsappStore(path, account);
    stores.push(store);
    expect(store.listChanges(repaired.nextAfter, 200).messages).toEqual([]);
  });

  it.each(["pollCreationMessage", "pollCreationMessageV2", "pollCreationMessageV3", "pollCreationMessageV5"])(
    "formats the question and options of %s without exposing its secret",
    (type) => {
      const poll = {
        ...message("poll"),
        message: {
          ephemeralMessage: {
            message: {
              [type]: { name: "Which day?", options: [{ optionName: "Monday" }, { optionName: "Tuesday" }] },
              messageContextInfo: { messageSecret: Buffer.alloc(32, 7) },
            },
          },
        },
      };
      const normalized = normalizeMessage(poll);
      expect(normalized).toMatchObject({ type, text: "Which day?\n- Monday\n- Tuesday" });
      expect(JSON.stringify(normalized)).not.toContain("messageSecret");
    },
  );

  it("repairs saved blank polls once and publishes them without changing their identity, date or payload", () => {
    let store = fixture();
    const poll = {
      ...message("poll"),
      message: {
        pollCreationMessageV3: { name: "Which day?", options: [{ optionName: "Monday" }, { optionName: "Tuesday" }] },
      },
    };
    store.saveMessages([poll, { ...message("envelope"), message: { secretEncryptedMessage: {} } }]);
    const before = store.listChanges(0, 200).nextAfter;
    const account = store.account;
    const path = join(directories.at(-1)!, "history.sqlite");
    stores.pop()!.close();
    const old = new DatabaseSync(path);
    const original = old.prepare("SELECT payload FROM messages WHERE message_id='poll'").get()!.payload;
    old.exec("UPDATE messages SET summary=json_set(summary,'$.text','') WHERE message_id='poll'");
    old.close();
    store = new WhatsappStore(path, account);
    stores.push(store);
    const repaired = store.listChanges(before, 200);
    expect(repaired.messages).toHaveLength(1);
    expect(repaired.messages[0]).toMatchObject({
      id: "poll",
      chatId: poll.key.remoteJid,
      fromMe: false,
      timestamp: 1700000000,
      text: "Which day?\n- Monday\n- Tuesday",
    });
    expect(Uint8Array.from(proto.WebMessageInfo.encode(store.getPayload(poll.key)!).finish())).toEqual(original);
    expect(store.getMessage(poll.key.remoteJid!, "envelope")?.text).toBe("");
    stores.pop()!.close();
    store = new WhatsappStore(path, account);
    stores.push(store);
    expect(store.listChanges(repaired.nextAfter, 200).messages).toEqual([]);
  });

  it("retains media decryption keys only in the original payload across message and change reads", () => {
    const store = fixture();
    const original = message("private-media");
    const mediaKey = Buffer.alloc(32, 42);
    original.message = {
      imageMessage: {
        caption: "Shipping label",
        mimetype: "image/jpeg",
        mediaKey,
        directPath: "/private-media-path",
        fileSha256: Buffer.alloc(32, 1),
        fileLength: 100,
        contextInfo: { quotedMessage: { imageMessage: { mediaKey: Buffer.alloc(32, 43) } } },
      },
    };
    store.saveMessages([original]);
    for (const output of [
      store.getMessage(original.key.remoteJid!, "private-media"),
      store.listMessages(original.key.remoteJid!, 20),
      store.listChanges(0, 20),
    ]) {
      expect(JSON.stringify(output)).not.toMatch(/mediaKey|directPath|private-media-path/);
    }
    expect(store.getMessage(original.key.remoteJid!, "private-media")).toMatchObject({
      text: "Shipping label",
      media: { mimeType: "image/jpeg", sizeBytes: 100, status: "not_downloaded" },
    });
    expect(Buffer.from(store.getPayload(original.key)!.message!.imageMessage!.mediaKey!)).toEqual(mediaKey);
  });

  it("publishes protocol subtypes for retained payloads once without changing sent dates", () => {
    let store = fixture();
    const maintenance = {
      ...message("sync"),
      message: { protocolMessage: { type: proto.Message.ProtocolMessage.Type.HISTORY_SYNC_NOTIFICATION } },
    };
    const edit = {
      ...message("edit"),
      message: { protocolMessage: { type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT } },
    };
    store.saveMessages([maintenance, edit, message("ordinary")]);
    expect(store.getMessage(maintenance.key.remoteJid!, "sync")?.protocolType).toBe("HISTORY_SYNC_NOTIFICATION");
    expect(store.getMessage(edit.key.remoteJid!, "edit")?.protocolType).toBe("MESSAGE_EDIT");
    const before = store.listChanges(0, 200).nextAfter;
    const account = store.account;
    const path = join(directories.at(-1)!, "history.sqlite");
    stores.pop()!.close();
    const old = new DatabaseSync(path);
    old.exec(
      "UPDATE messages SET summary=json_remove(summary,'$.protocolType') WHERE json_extract(summary,'$.type')='protocolMessage'",
    );
    old.close();
    store = new WhatsappStore(path, account);
    stores.push(store);
    const enriched = store.listChanges(before, 200);
    expect(enriched.messages.map((row) => row.protocolType).sort()).toEqual([
      "HISTORY_SYNC_NOTIFICATION",
      "MESSAGE_EDIT",
    ]);
    expect(enriched.messages.every((row) => row.timestamp === 1700000000)).toBe(true);
    stores.pop()!.close();
    store = new WhatsappStore(path, account);
    stores.push(store);
    expect(store.listChanges(enriched.nextAfter, 200).messages).toEqual([]);
  });

  it("retains and paginates more than 2,000 messages, including timestamp ties, across a restart", () => {
    let store = fixture();
    const originals = Array.from({ length: 2405 }, (_, i) =>
      message(String(i).padStart(5, "0"), 1700000000 + Math.floor(i / 3)),
    );
    store.saveMessages(originals);
    const firstPage = store.listMessages(originals[0]!.key.remoteJid!, 200);
    expect(firstPage.messages).toHaveLength(200);
    const account = store.account;
    stores.pop()!.close();
    store = new WhatsappStore(join(directories.at(-1)!, "history.sqlite"), account);
    stores.push(store);
    const seen = new Set(firstPage.messages.map((item) => item.id));
    let cursor = firstPage.nextCursor;
    while (cursor) {
      const page = store.listMessages(originals[0]!.key.remoteJid!, 200, cursor);
      for (const item of page.messages) {
        expect(seen.has(item.id)).toBe(false);
        seen.add(item.id);
      }
      cursor = page.nextCursor;
    }
    expect(seen.size).toBe(2405);
    expect(store.getMessage(originals[0]!.key.remoteJid!, "00000")?.text).toBe("Message 00000");
    expect(store.counts().messageCount).toBe(2405);
  });

  it("keeps contact labels out of chat pages and promotes them when a chat or message arrives", () => {
    const store = fixture();
    const alice = "15550000002@s.whatsapp.net";
    const bob = "42@lid";
    store.saveContacts([
      { id: alice, name: "Alice" },
      { id: bob, notify: "Bob" },
      { id: "status@broadcast", name: "Status" },
    ]);
    expect(store.contactLabels()).toEqual(
      new Map([
        [alice, "Alice"],
        [bob, "Bob"],
      ]),
    );
    expect(store.listChats(1)).toEqual({ chats: [], nextCursor: null });
    expect(store.counts().chatCount).toBe(0);

    store.saveChats([{ id: bob, unreadCount: 2 }]);
    store.saveContacts([{ id: bob, name: "Robert" }, { id: bob }]);
    expect(store.listChats(1)).toMatchObject({
      chats: [{ id: bob, name: "Robert", unreadCount: 2, messageCount: 0 }],
      nextCursor: null,
    });
    store.saveMessages([message("hello", 1700000000, alice)]);
    expect(store.listChanges(0, 1).messages).toMatchObject([{ chatName: "Alice" }]);
    expect(store.listChats(1)).toMatchObject({ chats: [{ id: alice, name: "Alice" }], nextCursor: alice });
    expect(store.listChats(1, alice).chats.map((chat) => chat.id)).toEqual([bob]);
    expect(store.counts().chatCount).toBe(2);
  });

  it("classifies old address-book rows once without losing labels, real chats or change cursors", () => {
    let store = fixture();
    const account = store.account;
    const path = join(directories.at(-1)!, "history.sqlite");
    const saved = "15550000003@s.whatsapp.net";
    const sender = "15550000004@s.whatsapp.net";
    store.saveMessages([message("first", 0, sender)]);
    const cursor = store.listChanges(0, 10).nextAfter;
    stores.pop()!.close();
    const old = new DatabaseSync(path);
    old.exec("ALTER TABLE chats DROP COLUMN is_chat");
    const insert = old.prepare("INSERT INTO chats(account,id,name,unread_count,timestamp) VALUES (?,?,?,?,?)");
    insert.run(account, saved, "Saved", 0, null);
    insert.run(account, "23@lid", "Repeated", 0, 0);
    insert.run(account, "room@g.us", "Group", 0, null);
    insert.run(account, "24@lid", "Unread", 1, null);
    insert.run(account, "25@lid", "Dated", 0, 100);
    insert.run("other", sender, "Other account contact", 0, null);
    old.close();

    store = new WhatsappStore(path, account);
    stores.push(store);
    expect(store.contactLabels().get(saved)).toBe("Saved");
    expect(store.contactLabels().get("23@lid")).toBe("Repeated");
    expect(store.listChats(10).chats.map((chat) => chat.id)).toEqual([sender, "24@lid", "25@lid", "room@g.us"]);
    expect(store.listChanges(cursor, 10).messages).toEqual([]);
    store.saveChats([{ id: saved }]);
    stores.pop()!.close();
    store = new WhatsappStore(path, account);
    stores.push(store);
    expect(store.counts().chatCount).toBe(5);
    const other = new WhatsappStore(path, "other");
    stores.push(other);
    expect(other.counts().chatCount).toBe(0);
    expect(other.contactLabels().get(sender)).toBe("Other account contact");
  });

  it("pages beyond 200 chats and rejects cursors used against another chat or account", () => {
    const store = fixture();
    store.saveMessages(
      Array.from({ length: 251 }, (_, i) => message("id", 1700000000, `chat-${String(i).padStart(3, "0")}@g.us`)),
    );
    store.saveContacts([{ id: "chat-000@g.us", name: "Known chat" }]);
    store.saveContacts([{ id: "chat-000@g.us" }]);
    const first = store.listChats(200);
    expect(first.chats[0]!.name).toBe("Known chat");
    expect(first.chats).toHaveLength(200);
    expect(store.listChats(200, first.nextCursor!).chats).toHaveLength(51);
    store.saveMessages([message("first"), message("second")]);
    const cursor = store.listMessages("15550000002@s.whatsapp.net", 1).nextCursor!;
    expect(() => store.listMessages("other@g.us", 20, cursor)).toThrow(/another account or chat/);
    const other = new WhatsappStore(join(directories.at(-1)!, "history.sqlite"), "other@s.whatsapp.net");
    stores.push(other);
    expect(other.counts().messageCount).toBe(0);
    expect(() => other.listMessages("15550000002@s.whatsapp.net", 20, cursor)).toThrow(/another account or chat/);
    expect(() => store.listMessages("15550000002@s.whatsapp.net", 20, "invalid")).toThrow(/cursor/);
  });

  it("resumes a change cursor for backfilled history and edits without repeating unchanged messages", () => {
    const store = fixture();
    const original = message("recent");
    store.saveMessages([original]);
    const first = store.listChanges(0, 200);
    store.saveMessages([original]);
    expect(store.listChanges(first.nextAfter, 200).messages).toEqual([]);
    store.saveMessages([message("historical", 1400000000)]);
    store.applyUpdates([{ key: original.key, update: { message: { conversation: "Corrected text" } } }]);
    const next = store.listChanges(first.nextAfter, 200);
    expect(next.messages.map((item) => item.text)).toEqual(["Message historical", "Corrected text"]);
    store.markDeleted([original.key]);
    expect(store.listChanges(next.nextAfter, 200).messages[0]).toMatchObject({ deleted: true, text: "Corrected text" });
  });

  it("retained imports never replace richer received originals, and incomplete events preserve content", () => {
    const store = fixture();
    const source = message("original");
    store.importRetained([normalizeMessage(source)]);
    expect(store.getMessage(source.key.remoteJid!, "original")?.provenance).toBe("retained_import");
    expect(store.getPayload(source.key)).toBeUndefined();
    store.saveMessages([source]);
    store.importRetained([{ ...normalizeMessage(source), text: "Stale" }]);
    store.saveMessages([{ key: source.key, status: 3 }]);
    expect(store.getMessage(source.key.remoteJid!, "original")).toMatchObject({
      text: "Message original",
      provenance: "received",
    });
    expect(store.getPayload(source.key)?.message?.conversation).toBe("Message original");
  });

  it("publishes a retained source edit time once without treating receipts or media bookkeeping as edits", () => {
    let store = fixture();
    const source = message("edited-photo");
    source.message = { imageMessage: { caption: "Before", mimetype: "image/jpeg", fileSha256: Buffer.alloc(32, 1) } };
    store.saveMessages([source]);
    expect(store.getMessage(source.key.remoteJid!, source.key.id!)?.editedTimestamp).toBeUndefined();
    store.applyUpdates([
      {
        key: source.key,
        update: {
          message: {
            editedMessage: { message: { imageMessage: { ...source.message.imageMessage, caption: "After" } } },
          },
          messageTimestamp: 1700000010,
        },
      },
    ]);
    const payload = store.getPayload(source.key)!;
    const payloadBytes = proto.WebMessageInfo.encode(payload).finish();
    const account = store.account;
    const path = join(directories.at(-1)!, "history.sqlite");
    const before = store.listChanges(0, 200).nextAfter;
    stores.pop()!.close();
    const legacy = new DatabaseSync(path);
    legacy.exec("UPDATE messages SET summary=json_remove(summary,'$.editedTimestamp') WHERE message_id='edited-photo'");
    legacy.close();
    store = new WhatsappStore(path, account);
    stores.push(store);
    store.saveMessages([payload]);
    const repaired = store.listChanges(before, 200);
    expect(repaired.messages).toHaveLength(1);
    expect(repaired.messages[0]).toMatchObject({
      id: source.key.id,
      timestamp: 1700000000,
      editedTimestamp: 1700000010,
      text: "After",
    });
    expect(proto.WebMessageInfo.encode(store.getPayload(source.key)!).finish()).toEqual(payloadBytes);
    store.saveMessages([payload]);
    expect(store.listChanges(repaired.nextAfter, 200).messages).toEqual([]);
    store.applyUpdates([{ key: source.key, update: { status: 3 } }]);
    store.saveMessages([{ key: source.key, status: 4 }]);
    store.updateMedia(source.key, { status: "downloaded", fileName: "photo.jpg", error: null });
    expect(store.getMessage(source.key.remoteJid!, source.key.id!)).toMatchObject({
      timestamp: 1700000000,
      editedTimestamp: 1700000010,
    });
    expect(store.listMessages(source.key.remoteJid!, 20).messages[0]?.editedTimestamp).toBe(1700000010);
  });

  it("preserves downloaded media through receipt updates and keeps original dates when legacy payloads return", () => {
    const store = fixture();
    const original = message("photo");
    original.message = { imageMessage: { mimetype: "image/jpeg", fileSha256: Buffer.alloc(32, 1), fileLength: 10 } };
    store.importRetained([normalizeMessage(original)]);
    store.saveMessages([{ ...original, messageTimestamp: undefined }]);
    expect(store.getMessage(original.key.remoteJid!, "photo")?.timestamp).toBe(1700000000);
    store.saveMessages([{ ...original, messageTimestamp: 1699999998 }]);
    expect(store.getMessage(original.key.remoteJid!, "photo")?.timestamp).toBe(1700000000);
    expect(Number(store.getPayload(original.key)?.messageTimestamp)).toBe(1699999998);
    expect(store.getMessage(original.key.remoteJid!, "photo")?.editedTimestamp).toBeUndefined();
    store.updateMedia(original.key, { status: "downloaded", fileName: "photo.jpg", error: null });
    store.saveMessages([{ key: original.key, status: 3 }]);
    expect(store.getMessage(original.key.remoteJid!, "photo")?.media).toMatchObject({
      status: "downloaded",
      fileName: "photo.jpg",
    });
  });

  it("reads wrapped text and records media as not downloaded", () => {
    const wrapped = {
      ...message("wrapped"),
      message: { ephemeralMessage: { message: { extendedTextMessage: { text: "Wrapped content" } } } },
    };
    expect(normalizeMessage(wrapped).text).toBe("Wrapped content");
    const media = { ...message("image"), message: { imageMessage: { caption: "Caption", mimetype: "image/jpeg" } } };
    expect(normalizeMessage(media)).toMatchObject({
      text: "Caption",
      media: { mimeType: "image/jpeg", status: "not_downloaded" },
    });
  });

  it("retains distinct fromMe keys and requires disambiguation on exact reads", () => {
    const store = fixture();
    const incoming = message("same");
    store.saveMessages([incoming, { ...incoming, key: { ...incoming.key, fromMe: true } }]);
    expect(store.counts().messageCount).toBe(2);
    expect(() => store.getMessage(incoming.key.remoteJid!, "same")).toThrow(/fromMe/);
    expect(store.getMessage(incoming.key.remoteJid!, "same", true)?.fromMe).toBe(true);
  });
});

describe("older-history retrieval", () => {
  it("records explicit history results without scheduling another request", () => {
    const store = fixture();
    store.saveMessages([message("recent")]);
    const anchor = store.oldest("15550000002@s.whatsapp.net")!;
    store.startHistory({ ...anchor, requestId: "manual", requestedAt: Date.now() });
    store.saveMessages([message("older", 1500000000)]);
    store.receiveHistory("manual", [anchor.chatId]);
    expect(store.listChats(10).chats[0]!.historyState).toBe("received");
    expect(store.pendingHistory()).toBeUndefined();
  });

  it("sends the history protocol request exclusively to the account's own phone", async () => {
    const relayMessage = vi.fn(async () => "request");
    const socket = { user: { id: "15550000001:29@s.whatsapp.net" }, relayMessage } as unknown as WASocket;
    const request = {
      chatId: "target@g.us",
      messageId: "anchor",
      fromMe: false,
      timestamp: 1500000000,
      requestId: "request",
      requestedAt: Date.now(),
    };
    await requestOlderHistory(socket, request);
    expect(relayMessage).toHaveBeenCalledWith(
      "15550000001@s.whatsapp.net",
      expect.objectContaining({
        protocolMessage: expect.objectContaining({
          peerDataOperationRequestMessage: expect.objectContaining({
            historySyncOnDemandRequest: expect.objectContaining({
              chatJid: "target@g.us",
              oldestMsgTimestampMs: 1500000000,
            }),
          }),
        }),
      }),
      expect.objectContaining({
        messageId: "request",
        additionalAttributes: expect.objectContaining({ privacy_sensitive: "1", category: "peer" }),
      }),
    );
  });
});
