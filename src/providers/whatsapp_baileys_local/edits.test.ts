import type { WAMessage, WAMessageKey } from "@whiskeysockets/baileys";

import { proto } from "@whiskeysockets/baileys";
import { createCipheriv, hkdfSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { WhatsappStore } from "./store.ts";

const account = "15550000001@s.whatsapp.net";
const peer = "15550000002@s.whatsapp.net";
const secret = Buffer.alloc(32, 7);
const sentAt = 1700000000;
const directories: string[] = [];
const stores: WhatsappStore[] = [];

function fixture(ownLid?: string): WhatsappStore {
  const directory = mkdtempSync(join(tmpdir(), "whatsapp-edits-"));
  directories.push(directory);
  const store = new WhatsappStore(join(directory, "history.sqlite"), account, ownLid);
  stores.push(store);
  return store;
}

function original(key: WAMessageKey = { remoteJid: peer, id: "original", fromMe: false }): WAMessage {
  return {
    key,
    messageTimestamp: sentAt,
    message: { conversation: "Meet at 5", messageContextInfo: { messageSecret: secret } },
  };
}

interface EditFixture {
  original: WAMessage;
  id?: string;
  timestamp?: number;
  author?: string;
  editor?: string;
  key?: WAMessageKey;
  targetId?: string;
  text?: string;
}

function encryptedEdit(options: EditFixture): WAMessage {
  const source = options.original;
  const author = options.author ?? (source.key.fromMe ? account : peer);
  const editor = options.editor ?? author;
  const timestamp = options.timestamp ?? sentAt + 10;
  const iv = Buffer.alloc(12, 4);
  const key = hkdfSync(
    "sha256",
    secret,
    Buffer.alloc(32),
    Buffer.from(`${source.key.id}${author}${editor}Message Edit`),
    32,
  );
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plaintext = proto.Message.encode({
    protocolMessage: {
      type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
      key: { ...source.key, id: options.targetId ?? source.key.id, fromMe: true },
      timestampMs: timestamp * 1000,
      editedMessage: { conversation: options.text ?? "Meet at 6" },
    },
  }).finish();
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return {
    key: options.key ?? { ...source.key, id: options.id ?? "edit" },
    messageTimestamp: timestamp,
    message: {
      secretEncryptedMessage: {
        targetMessageKey: { ...source.key, remoteJid: "peer-alias@lid", fromMe: true },
        secretEncType: proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT,
        encIv: iv,
        encPayload: ciphertext,
      },
    },
  };
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

it("applies an incoming encrypted edit through the existing update path and preserves its raw envelope", () => {
  const store = fixture();
  const source = original(),
    edit = encryptedEdit({ original: source });
  store.saveMessages([source]);
  const before = store.listChanges(0, 200).nextAfter;
  const apply = vi.spyOn(store, "applyUpdates");
  store.saveMessages([edit]);
  expect(apply).toHaveBeenCalledOnce();
  expect(apply.mock.calls[0]![0][0]!.key).toEqual(source.key);
  expect(store.getMessage(peer, "original")).toMatchObject({
    id: "original",
    fromMe: false,
    timestamp: sentAt,
    text: "Meet at 6",
    editedTimestamp: sentAt + 10,
  });
  expect(store.listChanges(before, 200).messages.map((m) => [m.id, m.text])).toEqual([
    ["edit", ""],
    ["original", "Meet at 6"],
  ]);
  expect(proto.WebMessageInfo.encode(store.getPayload(edit.key)!).finish()).toEqual(
    proto.WebMessageInfo.encode(edit).finish(),
  );
  expect(Buffer.from(store.getPayload(source.key)!.message!.messageContextInfo!.messageSecret!)).toEqual(secret);
  expect(JSON.stringify(store.listChanges(before, 200))).not.toMatch(/encPayload|encIv|messageSecret/);
  const after = store.listChanges(0, 200).nextAfter;
  store.saveMessages([edit]);
  expect(store.listChanges(after, 200).messages).toEqual([]);
});

it("processes an edit before its original within a history batch and keeps the result across restart", () => {
  let store = fixture();
  const source = original(),
    edit = encryptedEdit({ original: source });
  store.saveMessages([edit, source]);
  expect(store.getMessage(peer, "original")?.text).toBe("Meet at 6");
  expect(store.getMessage(peer, "original")?.editedTimestamp).toBe(sentAt + 10);
  const after = store.listChanges(0, 200).nextAfter;
  stores.pop()!.close();
  store = new WhatsappStore(join(directories.at(-1)!, "history.sqlite"), account);
  stores.push(store);
  expect(store.getMessage(peer, "original")?.text).toBe("Meet at 6");
  expect(store.listChanges(after, 200).messages).toEqual([]);
});

it("retains the original secret through ordinary and encrypted edits and ignores an older encrypted edit", () => {
  const store = fixture(),
    source = original();
  store.saveMessages([source]);
  store.applyUpdates([
    {
      key: source.key,
      update: {
        message: { editedMessage: { message: { conversation: "Meet at 5:30" } } },
        messageTimestamp: sentAt + 5,
      },
    },
  ]);
  const newer = encryptedEdit({ original: source, id: "newer", timestamp: sentAt + 20, text: "Meet at 7" });
  expect(store.getMessage(peer, "original")).toMatchObject({ timestamp: sentAt, editedTimestamp: sentAt + 5 });
  const older = encryptedEdit({ original: source, id: "older", timestamp: sentAt + 10 });
  store.saveMessages([newer, older]);
  expect(store.getMessage(peer, "original")).toMatchObject({
    text: "Meet at 7",
    timestamp: sentAt,
    editedTimestamp: sentAt + 20,
  });
  expect(Buffer.from(store.getPayload(source.key)!.message!.messageContextInfo!.messageSecret!)).toEqual(secret);
  store.saveMessages([encryptedEdit({ original: source, id: "latest", timestamp: sentAt + 30, text: "Meet at 8" })]);
  expect(store.getMessage(peer, "original")?.text).toBe("Meet at 8");
  expect(store.getMessage(peer, "original")?.editedTimestamp).toBe(sentAt + 30);
});

it("uses the account's LID to read an outgoing edit", () => {
  const lid = "own@lid",
    store = fixture(lid);
  const source = original({ remoteJid: peer, id: "original", fromMe: true });
  store.saveMessages([source, encryptedEdit({ original: source, author: lid })]);
  expect(store.getMessage(peer, "original", true)?.text).toBe("Meet at 6");
});

it("accepts known PN/LID aliases for the same group author", () => {
  const store = fixture(),
    lid = "peer@lid";
  const source = original({
    remoteJid: "group@g.us",
    id: "original",
    fromMe: false,
    participant: peer,
    participantAlt: lid,
  });
  const edit = encryptedEdit({
    original: source,
    author: lid,
    key: { ...source.key, id: "edit", participant: lid, participantAlt: peer },
  });
  store.saveMessages([source, edit]);
  expect(store.getMessage("group@g.us", "original")?.text).toBe("Meet at 6");
});

it("rejects another group member's edit even when that member knows the original message secret", () => {
  const store = fixture(),
    attacker = "15550000003@s.whatsapp.net";
  const source = original({ remoteJid: "group@g.us", id: "original", fromMe: false, participant: peer });
  const edit = encryptedEdit({
    original: source,
    editor: attacker,
    key: { ...source.key, id: "edit", participant: attacker },
  });
  store.saveMessages([source, edit]);
  expect(store.getMessage("group@g.us", "original")?.text).toBe("Meet at 5");
});

it.each([
  "missing secret",
  "missing original",
  "tampered ciphertext",
  "wrong target",
  "wrong event type",
  "invalid IV",
])("retains an unreadable envelope without applying it: %s", (reason) => {
  const store = fixture(),
    source = original();
  const edit = encryptedEdit({ original: source, targetId: reason === "wrong target" ? "another" : undefined });
  const envelope = edit.message!.secretEncryptedMessage!;
  if (reason === "missing secret") source.message = { conversation: "Meet at 5" };
  if (reason === "tampered ciphertext") envelope.encPayload![0]! ^= 1;
  if (reason === "wrong event type")
    envelope.secretEncType = proto.Message.SecretEncryptedMessage.SecretEncType.EVENT_EDIT;
  if (reason === "invalid IV") envelope.encIv = Buffer.alloc(4);
  if (reason !== "missing original") store.saveMessages([source]);
  const apply = vi.spyOn(store, "applyUpdates");
  store.saveMessages([edit]);
  expect(apply).not.toHaveBeenCalled();
  expect(store.getMessage(peer, "original")?.text).toBe(reason === "missing original" ? undefined : "Meet at 5");
  expect(store.getPayload(edit.key)).toBeDefined();
});
