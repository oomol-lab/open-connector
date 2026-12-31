import type { DraftRef } from "./drafts.ts";
import type { MailCredential, MailSendResult } from "./protocol.ts";
import type { ImapFlow } from "imapflow";
import type { AddressObject } from "mailparser";

import { hasCapability } from "imapflow/lib/tools";
import { simpleParser } from "mailparser";
import { Buffer } from "node:buffer";
import MailComposer from "nodemailer/lib/mail-composer";
import { normalizeDomain } from "nodemailer/lib/shared";
import { fetchFlags } from "./batch.ts";
import { mailDraftByteLimit } from "./config.ts";
import { openDrafts, requireDraft } from "./drafts.ts";
import { checkMailSignal, MailProtocolError } from "./errors.ts";
import { resolveFolder } from "./folders.ts";

export interface SendDraftOptions extends DraftRef {
  saveToSent: boolean;
  sentFolder?: string;
}

export interface DraftSubmission extends MailSendResult {
  folder: string;
  uid: number;
  uidValidity: string | null;
  delivery: "sent" | "partial" | "unknown";
  cleanup: "removed" | "retained" | "unknown";
  sentCopy: "not_requested" | "skipped" | "saved" | "unknown";
}

function addresses(field: AddressObject | AddressObject[] | undefined) {
  if (!field) return [];
  return (Array.isArray(field) ? field : [field])
    .flatMap((field) => field.value)
    .flatMap((entry) => entry.group ?? [entry])
    .map(({ name, address }) => {
      if (!address || !/^[^\s<>,;:"\\@]+@[^\s<>,;:"\\@]+$/.test(address) || /[\0\r\n]/.test(address + name)) {
        throw new MailProtocolError(
          "invalid_input",
          "Draft contains an unsupported address. Review the recipients in your mail client.",
        );
      }
      return { name, address };
    });
}

function canonicalSender(email: string) {
  const at = email.lastIndexOf("@");
  return email.slice(0, at + 1) + normalizeDomain(email.slice(at + 1), false);
}

// Rebuild the outer headers from a small allowlist. Keep MIME bytes (including
// multipart boundaries, attachments and inline images) intact, but never send
// the stored From, Bcc, Resent-* or other arbitrary draft headers verbatim.
async function prepareSubmission(source: Buffer, sender: string) {
  const end = source.indexOf("\r\n\r\n");
  if (end < 0 || end > 128 * 1024)
    throw new MailProtocolError("invalid_input", "The draft has invalid or oversized MIME headers.");
  const parsed = await simpleParser(source.subarray(0, end + 4));
  const node = new MailComposer({
    raw: source,
    from: sender,
    to: addresses(parsed.to),
    cc: addresses(parsed.cc),
    bcc: addresses(parsed.bcc),
    replyTo: addresses(parsed.replyTo),
    subject: parsed.subject,
    references: parsed.references,
    inReplyTo: parsed.inReplyTo,
    disableFileAccess: true,
    disableUrlAccess: true,
  }).compile();
  const envelope = node.getEnvelope();
  if (!envelope.to.length || !envelope.from || canonicalSender(envelope.from) !== canonicalSender(sender)) {
    throw new MailProtocolError("invalid_input", "A valid sender and at least one draft recipient are required.");
  }
  node.setHeader("Content-Type", "text/plain");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const key of [
    "content-type",
    "content-transfer-encoding",
    "content-disposition",
    "content-id",
    "content-language",
  ]) {
    const lines = parsed.headerLines.filter((header) => header.key === key);
    const line = lines[0]?.line;
    if (!line) continue;
    // mailparser exposes headerLines as binary strings, not decoded UTF-8.
    // Rebuilding a prepared header directly from one double-encodes filenames.
    let decoded: string;
    try {
      decoded = decoder.decode(Buffer.from(line, "latin1"));
    } catch {
      throw new MailProtocolError("invalid_input", "The draft contains an invalid UTF-8 MIME header.");
    }
    const value = decoded
      .slice(decoded.indexOf(":") + 1)
      .replaceAll(/\r?\n[ \t]+/g, " ")
      .trim();
    if (lines.length !== 1 || !value || /[\0\r\n]/.test(value)) {
      throw new MailProtocolError("invalid_input", "The draft contains ambiguous MIME headers.");
    }
    node.setHeader(key, { prepared: true, value });
  }
  const messageId = node.messageId();
  const raw = Buffer.concat([Buffer.from(node.buildHeaders()), source.subarray(end)]);
  return { envelope, messageId, raw, disableFileAccess: true, disableUrlAccess: true };
}

async function loadSubmission(client: ImapFlow, ref: DraftRef, sender: string) {
  const message = await client.fetchOne(
    ref.uid,
    {
      uid: true,
      flags: true,
      size: true,
      source: { maxLength: mailDraftByteLimit + 1 },
    },
    { uid: true },
  );
  requireDraft(client, message, ref.uid);
  if (!message.source || message.size !== message.source.length || message.size > mailDraftByteLimit) {
    throw new MailProtocolError("invalid_input", "Cannot send an incomplete draft or a message larger than 5 MiB.");
  }
  return await prepareSubmission(message.source, sender);
}

export async function submitDraft(
  client: ImapFlow,
  credential: MailCredential,
  ref: SendDraftOptions,
  send: (input: Record<string, unknown>) => Promise<MailSendResult | null>,
): Promise<DraftSubmission> {
  const { folder, uidValidity, readOnly } = await openDrafts(client, ref, false);
  const sentFolder = ref.saveToSent ? await resolveFolder(client, ref.sentFolder, "\\Sent") : undefined;
  if (sentFolder === folder) throw new MailProtocolError("invalid_input", "Sent and Drafts folders must differ.");
  const submission = await loadSubmission(client, ref, credential.email);
  checkMailSignal(ref.signal);
  const result = await send(submission);
  const response: DraftSubmission = {
    folder,
    uid: ref.uid,
    uidValidity,
    messageId: submission.messageId,
    accepted: result?.accepted ?? [],
    rejected: result?.rejected ?? [],
    response: result?.response ?? "",
    delivery: "unknown",
    cleanup: "retained",
    sentCopy: sentFolder ? "skipped" : "not_requested",
  };
  if (!response.accepted.length) return response;
  if (response.rejected.length || response.accepted.length !== submission.envelope.to.length) {
    response.delivery = "partial";
    return response;
  }
  // From here on SMTP has accepted the message. Report IMAP outcomes as
  // data; a cleanup error must never turn into a retryable send failure.
  response.delivery = "sent";
  if (sentFolder && !ref.signal?.aborted) {
    response.sentCopy = "unknown";
    try {
      if (await client.append(sentFolder, submission.raw, ["\\Seen"])) response.sentCopy = "saved";
    } catch {
      // APPEND may have succeeded even if its response never reached us.
    }
    if (response.sentCopy !== "saved") return response;
  }
  try {
    if (readOnly || ref.signal?.aborted || !hasCapability(client, "UIDPLUS")) return response;
    response.cleanup = "unknown";
    const current = await client.fetchOne(ref.uid, { uid: true, flags: true }, { uid: true });
    requireDraft(client, current, ref.uid);
    if (ref.signal?.aborted) return response;
    if ((await client.messageDelete([ref.uid], { uid: true })) && !(await fetchFlags(client, [ref.uid])).has(ref.uid)) {
      response.cleanup = "removed";
    }
  } catch {
    // Keep the confirmed SMTP result even if the draft changed or IMAP disconnected.
  }
  return response;
}
