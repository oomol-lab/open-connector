import type { MailCredential, MailSendInput } from "./protocol.ts";
import type { FetchMessageObject, ImapFlow } from "imapflow";
import type { MailComposerOptions } from "nodemailer/lib/mail-composer";

import { Buffer } from "node:buffer";
import MailComposer from "nodemailer/lib/mail-composer";
import { recordOrEmpty } from "../../core/cast.ts";
import { mailDraftByteLimit, maxImapUid } from "./config.ts";
import { checkMailSignal, MailProtocolError } from "./errors.ts";
import { checkUidValidity, hasMailFlag, requireSelectedMailbox, resolveFolder } from "./folders.ts";

export interface DraftRef {
  folder?: string;
  uid: number;
  expectedUidValidity?: string;
  signal?: AbortSignal;
}

interface OpenedDrafts {
  folder: string;
  uidValidity: string | null;
  readOnly: boolean;
}

export interface DraftSaveResult {
  status: "saved" | "unknown";
  folder: string;
  uid: number | null;
  uidValidity: string | null;
  messageId: string;
}

export function requireDraft(
  client: ImapFlow,
  message: FetchMessageObject | false | undefined,
  uid: number,
): asserts message is FetchMessageObject {
  if (!message || message.uid !== uid) {
    requireSelectedMailbox(client);
    throw new MailProtocolError("uid_not_found", "Draft UID not found.");
  }
  requireDraftFlags(message.flags);
}

export function requireDraftFlags(flags: Set<string> | undefined): void {
  if (!hasMailFlag(flags, "\\Draft") || hasMailFlag(flags, "\\Deleted")) {
    throw new MailProtocolError("invalid_input", "The UID must identify a non-deleted message marked as a draft.");
  }
}

export async function openDrafts(client: ImapFlow, ref: DraftRef, readOnly: boolean): Promise<OpenedDrafts> {
  checkMailSignal(ref.signal);
  const folder = await resolveFolder(client, ref.folder, "\\Drafts");
  const mailbox = await client.mailboxOpen(folder, { readOnly });
  const uidValidity = checkUidValidity(mailbox, ref.expectedUidValidity);
  return { folder, uidValidity, readOnly: mailbox.readOnly === true };
}

export function outgoingMessage(
  credential: MailCredential,
  input: MailSendInput,
): MailComposerOptions & Record<string, unknown> {
  return {
    from: credential.email,
    to: input.to,
    ...(input.cc ? { cc: input.cc } : {}),
    ...(input.bcc ? { bcc: input.bcc } : {}),
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
    ...(input.references ? { references: input.references } : {}),
    subject: input.subject,
    ...(input.text !== undefined ? { text: input.text } : {}),
    ...(input.html !== undefined ? { html: input.html } : {}),
    ...(input.attachments
      ? {
          attachments: input.attachments.map((attachment) => ({
            filename: attachment.filename,
            ...(attachment.contentType ? { contentType: attachment.contentType } : {}),
            path: attachment.filePath,
          })),
        }
      : {}),
    disableUrlAccess: true,
  };
}

async function buildDraft(credential: MailCredential, input: MailSendInput) {
  const node = new MailComposer(outgoingMessage(credential, input)).compile();
  // Bcc must survive storage, but never appears in the SMTP message.
  node.keepBcc = true;
  const messageId = node.messageId();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of node.createReadStream()) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > mailDraftByteLimit)
      throw new MailProtocolError("invalid_input", "The encoded draft exceeds the 5 MiB message limit.");
    chunks.push(bytes);
  }
  return { messageId, source: Buffer.concat(chunks, size) };
}

export async function saveDraft(
  client: ImapFlow,
  credential: MailCredential,
  input: MailSendInput,
  path?: string,
  signal?: AbortSignal,
): Promise<DraftSaveResult> {
  const folder = await resolveFolder(client, path, "\\Drafts");
  const { messageId, source } = await buildDraft(credential, input);
  checkMailSignal(signal);
  // APPEND before SELECT: without APPENDUID a concurrently appended message
  // could otherwise be mistaken for ours by sequence number.
  const appended = await client.append(folder, source, ["\\Draft", "\\Seen"]).catch((error: unknown) => {
    const { responseStatus, serverResponseCode } = recordOrEmpty(error);
    if (
      responseStatus === "NO" ||
      responseStatus === "BAD" ||
      serverResponseCode === "APPENDLIMIT" ||
      error instanceof MailProtocolError
    )
      throw error;
    // The connection can drop after the server stored the literal. Expose
    // the original Message-ID so the caller can reconcile without replay.
    return null;
  });
  if (!appended) return { status: "unknown", folder, uid: null, uidValidity: null, messageId };
  if (
    appended.uidValidity &&
    appended.uidValidity > 0n &&
    appended.uidValidity <= maxImapUid &&
    appended.uid &&
    appended.uid > 0 &&
    appended.uid <= maxImapUid
  ) {
    return { status: "saved", folder, uid: appended.uid, uidValidity: String(appended.uidValidity), messageId };
  }
  // The save succeeded. A failed follow-up lookup must not invite another APPEND.
  if (!signal?.aborted) {
    try {
      const mailbox = await client.mailboxOpen(folder, { readOnly: true });
      const hits = await client.search({ draft: true, header: { "Message-ID": messageId } }, { uid: true });
      const uid = hits && hits.length === 1 ? hits[0] : undefined;
      if (uid && mailbox.uidValidity) {
        const match = await client.fetchOne(uid, { uid: true, envelope: true, flags: true }, { uid: true });
        requireDraft(client, match, uid);
        if (match.envelope?.messageId === messageId)
          return { status: "saved", folder, uid, uidValidity: String(mailbox.uidValidity), messageId };
      }
    } catch {
      // Some servers do not index appended messages immediately.
    }
  }
  return { status: "saved", folder, uid: null, uidValidity: null, messageId };
}
