import type { GuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import type { BatchResult, MailBatch, TransferResult, UidResult } from "./batch.ts";
import type { DraftRef, DraftSaveResult } from "./drafts.ts";
import type { FolderChange, FolderChangeResult } from "./folders.ts";
import type { DraftSubmission, SendDraftOptions } from "./submit-draft.ts";
import type {
  FetchMessageObject,
  ImapFlowOptions,
  MailboxObject,
  MessageStructureObject,
  SearchObject,
} from "imapflow";
import type { LookupFunction, Socket, TcpNetConnectOpts } from "node:net";

import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect as connectSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { connect as connectTls } from "node:tls";
import nodemailer from "nodemailer";
import { resolveGuardedEgressTarget } from "../../core/guarded-fetch.ts";
import { createPinnedLookup } from "../../core/guarded-socket.ts";
import { isIpAddress, isPrivateNetworkAccessAllowed } from "../../core/request.ts";
import { isCloudflareWorkerRuntime } from "../../core/runtime-execution.ts";
import { requireWritable, transferMessages, updateFlags } from "./batch.ts";
import {
  mailAttachmentDownloadByteLimit,
  mailConnectionTimeoutMs,
  mailImapPort,
  mailSmtpPort,
  mailMessageFetchByteLimit,
} from "./config.ts";
import { openDrafts, outgoingMessage, requireDraft, saveDraft } from "./drafts.ts";
import { checkMailSignal, MailProtocolError } from "./errors.ts";
import { changeFolder, checkUidValidity, hasMailFlag, requireSelectedMailbox } from "./folders.ts";
import { submitDraft } from "./submit-draft.ts";
import { sanitizeTempFileName } from "./temp-files.ts";

export interface MailCredential {
  email: string;
  authorizationCode: string;
  imapHost: string;
  smtpHost: string;
  /**
   * Submission port, when the mailbox does not offer implicit TLS on 465.
   * Providers with a hardcoded host leave it unset and keep 465.
   */
  smtpPort?: number;
  /** Use implicit TLS on a non-standard submission port. */
  smtpSecure?: boolean;
}

export interface MailProtocolConfig {
  displayName: string;
  attachmentFallbackPrefix: string;
  /**
   * Screen the resolved IP addresses of the mailbox hosts before connecting.
   *
   * Providers whose hosts are hardcoded do not need this: their hostnames are
   * part of the integration. It is meant for providers whose hosts come from
   * user input, where a save-time hostname check alone can be defeated by a DNS
   * record that only points at an internal address once the connection is made.
   */
  enforceHostNetworkPolicy?: boolean;
}

export interface MailSendInput {
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  inReplyTo?: string;
  references?: string;
  subject: string;
  text?: string;
  html?: string;
  attachments?: MailOutgoingAttachment[];
}

export interface MailOutgoingAttachment {
  filename: string;
  contentType?: string;
  filePath: string;
}

export interface MailSendResult {
  messageId: string | null;
  accepted: string[];
  rejected: string[];
  response: string;
}

export interface MailFolder {
  path: string;
  name: string;
  delimiter: string | null;
  flags: string[];
  specialUse: string | null;
}

export interface MailSearchCriteria {
  unseen?: boolean;
  from?: string;
  to?: string;
  subject?: string;
  text?: string;
  since?: string;
  before?: string;
}

export interface MailSearchPage {
  limit: number;
  beforeUid?: number;
}

export interface MailSearchSummariesResult {
  summaries: MailSummary[];
  nextBeforeUid: number | null;
}

export interface MailAddress {
  name: string | null;
  email: string | null;
}

export interface MailSummary {
  uid: number;
  messageId: string | null;
  subject: string | null;
  from: MailAddress | null;
  to: MailAddress[];
  date: string | null;
  flags: string[];
  seen: boolean;
  hasAttachments: boolean;
  size: number | null;
}

export interface MailAttachment {
  attachmentId: string;
  filename: string | null;
  contentType: string | null;
  size: number | null;
  contentId: string | null;
}

export interface MailDownloadedAttachment {
  attachmentId: string;
  filename: string | null;
  contentType: string | null;
  size: number | null;
  filePath: string;
  cleanup(): Promise<void>;
}

export interface MailFolderStatus {
  folder: string;
  messages: number | null;
  recent: number | null;
  unseen: number | null;
  uidNext: number | null;
  uidValidity: string | null;
}

interface MailFetchOptions {
  maxBytes: number;
  /** UIDVALIDITY observed when the caller obtained the UID, if known. */
  expectedUidValidity?: string;
}

export interface MailFetchedMessage {
  summary: MailSummary;
  /** Message-IDs to seed a reply's `References` header, oldest first. */
  references: string[];
  cc: MailAddress[];
  replyTo: MailAddress[];
  text: string | null;
  html: string | null;
  attachments: MailAttachment[];
  truncated: boolean;
}

interface BatchReadItem extends UidResult {
  summary?: MailSummary;
  body?: Pick<MailFetchedMessage, "cc" | "text" | "html" | "attachments" | "truncated">;
}

interface DraftContent extends Omit<MailFetchedMessage, "references"> {
  folder: string;
  uidValidity: string | null;
  bcc: MailAddress[];
}

export interface MailProtocol {
  sendDraft(credential: MailCredential, ref: SendDraftOptions): Promise<DraftSubmission>;
  deleteDraft(credential: MailCredential, ref: DraftRef, trashFolder?: string): Promise<TransferResult>;
  saveDraft(
    credential: MailCredential,
    input: MailSendInput,
    path?: string,
    signal?: AbortSignal,
  ): Promise<DraftSaveResult>;
  getDraft(credential: MailCredential, ref: DraftRef): Promise<DraftContent>;
  changeFolder(credential: MailCredential, change: FolderChange, signal?: AbortSignal): Promise<FolderChangeResult>;
  transfer(
    credential: MailCredential,
    batch: MailBatch,
    operation: "copy" | "move" | "trash",
    target?: string,
  ): Promise<TransferResult>;
  fetchBatch(credential: MailCredential, batch: MailBatch, includeBody: boolean): Promise<BatchResult<BatchReadItem>>;
  updateFlags(
    credential: MailCredential,
    batch: MailBatch,
    flag: "\\Seen" | "\\Flagged",
    enabled: boolean,
  ): Promise<BatchResult>;
  validateImapCredential(credential: MailCredential): Promise<void>;
  validateSmtpCredential(credential: MailCredential): Promise<void>;
  sendMail(credential: MailCredential, input: MailSendInput): Promise<MailSendResult>;
  listFolders(credential: MailCredential): Promise<MailFolder[]>;
  searchSummaries(
    credential: MailCredential,
    folder: string,
    criteria: MailSearchCriteria,
    page: MailSearchPage,
  ): Promise<MailSearchSummariesResult>;
  fetchMessage(
    credential: MailCredential,
    folder: string,
    uid: number,
    options: MailFetchOptions,
  ): Promise<MailFetchedMessage>;
  downloadAttachment(
    credential: MailCredential,
    folder: string,
    uid: number,
    attachmentId: string,
  ): Promise<MailDownloadedAttachment>;
  markSeen(credential: MailCredential, folder: string, uid: number): Promise<void>;
  markUnseen(credential: MailCredential, folder: string, uid: number): Promise<void>;
  moveMessage(credential: MailCredential, folder: string, uid: number, targetFolder: string): Promise<void>;
  deleteMessage(credential: MailCredential, folder: string, uid: number): Promise<void>;
  getFolderStatus(credential: MailCredential, folder: string): Promise<MailFolderStatus>;
}

export interface MailProtocolDependencies {
  createSmtpTransport?: (config: Record<string, unknown>) => MailSmtpTransport;
  createImapClient?: (config: Record<string, unknown>) => MailImapClient;
  lookup?: GuardedFetchDnsLookup;
  connectSocket?: (options: TcpNetConnectOpts) => Socket;
}

interface MailSmtpTransport {
  verify(): Promise<unknown>;
  sendMail(input: Record<string, unknown>): Promise<{
    messageId?: string;
    accepted?: unknown[];
    rejected?: unknown[];
    response?: string;
  }>;
  close(): void;
}

interface MailImapClient {
  connect(): Promise<void>;
  logout(): Promise<void>;
  close?(): void;
  list(): Promise<unknown[]>;
}

interface BodyPart {
  part: string;
  type: string;
  parameters: Record<string, string>;
  encoding: string | null;
  size: number | null;
}

function isDefinitiveSmtpError(error: unknown): boolean {
  if (error instanceof MailProtocolError) return true;
  const details = toRecord(error);
  if (!details) return false;
  if (typeof details.responseCode === "number" && details.responseCode >= 400) return true;
  if (
    details.timeoutType === "CONNECT_TIMEOUT" ||
    details.timeoutType === "GREETING_TIMEOUT" ||
    details.timeoutType === "UPGRADE_TIMEOUT"
  )
    return true;
  // Nodemailer also labels lost final DATA replies as CONN. Only definite
  // setup failures, not every socket error or idle timeout, are safe to surface.
  const command = readString(details.command);
  if (command && ["EHLO", "HELO", "STARTTLS", "MAIL FROM", "RCPT TO", "AUTH"].includes(command)) return true;
  const setupFailures = [
    "EAUTH",
    "EENVELOPE",
    "EDNS",
    "ETLS",
    "EREQUIRETLS",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ECONNREFUSED",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "CERT_HAS_EXPIRED",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "ERR_TLS_HANDSHAKE_TIMEOUT",
    "ERR_SSL_WRONG_VERSION_NUMBER",
  ];
  return [details.code, details.originalCode].some((code) => typeof code === "string" && setupFailures.includes(code));
}

function normalizeSmtpResult(result: Awaited<ReturnType<MailSmtpTransport["sendMail"]>>): MailSendResult {
  return {
    messageId: typeof result.messageId === "string" ? result.messageId : null,
    accepted: normalizeStringArray(result.accepted),
    rejected: normalizeStringArray(result.rejected),
    response: typeof result.response === "string" ? result.response : "",
  };
}

export function createMailProtocol(config: MailProtocolConfig, deps: MailProtocolDependencies = {}): MailProtocol {
  async function setSeen(credential: MailCredential, folder: string, uid: number, enabled: boolean) {
    await withMailbox(config, deps, credential, folder, false, async (client, mailbox) => {
      requireWritable(mailbox);
      const [result] = await updateFlags(client, { folder, uids: [uid] }, "\\Seen", enabled);
      if (result?.reason === "not_found") {
        throw new MailProtocolError("uid_not_found", "Mail message UID does not exist in the selected folder.");
      }
      if (result?.status !== "success") {
        throw new MailProtocolError("provider", "Could not confirm the message read status.");
      }
    });
  }

  return {
    async validateImapCredential(credential) {
      await withImapClient(config, deps, credential, async (client) => {
        await client.list();
      });
    },
    async validateSmtpCredential(credential) {
      const transport = await createSmtpTransport(config, deps, credential);
      try {
        await transport.verify();
      } catch (error) {
        throw mapLibraryError(error, config);
      } finally {
        transport.close();
      }
    },
    async sendMail(credential, input) {
      const transport = await createSmtpTransport(config, deps, credential);
      try {
        return normalizeSmtpResult(await transport.sendMail(outgoingMessage(credential, input)));
      } catch (error) {
        throw mapLibraryError(error, config);
      } finally {
        transport.close();
      }
    },
    async deleteDraft(credential, ref, trashFolder) {
      return await withImapClient(config, deps, credential, async (client) => {
        const { folder, uidValidity, readOnly } = await openDrafts(client, ref, false);
        requireWritable({ readOnly });
        return await transferMessages(
          client,
          { folder, uids: [ref.uid], signal: ref.signal },
          uidValidity,
          "discard",
          trashFolder,
        );
      });
    },
    async sendDraft(credential, ref) {
      return await withImapClient(config, deps, credential, (client) =>
        submitDraft(client, credential, ref, async (input) => {
          const transport = await createSmtpTransport(config, deps, credential);
          try {
            checkMailSignal(ref.signal);
            return normalizeSmtpResult(await transport.sendMail(input));
          } catch (error) {
            // A negative reply or failure before delivery is definitive. A
            // disconnect after DATA, on the other hand, is not safe to retry.
            if (isDefinitiveSmtpError(error)) throw error;
            return null;
          } finally {
            try {
              transport.close();
            } catch {
              // Closing a completed SMTP session cannot undo the submission.
            }
          }
        }),
      );
    },
    async saveDraft(credential, input, path, signal) {
      return await withImapClient(config, deps, credential, (client) =>
        saveDraft(client, credential, input, path, signal),
      );
    },
    async getDraft(credential, ref) {
      return await withImapClient(config, deps, credential, async (client) => {
        const { folder, uidValidity } = await openDrafts(client, ref, true);
        const message = await client.fetchOne(
          ref.uid,
          { uid: true, flags: true, envelope: true, size: true, bodyStructure: true },
          { uid: true },
        );
        requireDraft(client, message, ref.uid);
        const { summary, cc, replyTo, text, html, truncated, attachments } = await readMessage(
          client,
          message,
          mailMessageFetchByteLimit,
        );
        return {
          folder,
          uidValidity,
          summary,
          cc,
          bcc: normalizeEnvelopeAddresses(message, "bcc"),
          replyTo,
          text,
          html,
          truncated,
          attachments,
        };
      });
    },
    async listFolders(credential) {
      return await withImapClient(config, deps, credential, async (client) =>
        (await client.list()).map(normalizeMailbox),
      );
    },
    async searchSummaries(credential, folder, criteria, page) {
      return await withMailbox(config, deps, credential, folder, true, async (client) => {
        const uids = await searchUidsInMailbox(client, criteria);
        const { returnedUids, nextBeforeUid } = pageUids(uids, page.limit, page.beforeUid);
        return {
          summaries: await fetchSummariesInMailbox(client, returnedUids),
          nextBeforeUid,
        };
      });
    },
    async fetchBatch(credential, batch, includeBody) {
      const { folder, uids, expectedUidValidity, signal } = batch;
      return await withMailbox(config, deps, credential, folder, true, async (client, mailbox) => {
        const uidValidity = checkUidValidity(mailbox, expectedUidValidity);
        checkMailSignal(signal);
        const byUid = await fetchMetadata(client, uids);
        const results: BatchReadItem[] = [];
        // Bound the whole batch, even when each message has a large body.
        const budget = Math.floor(mailMessageFetchByteLimit / uids.length);
        for (const uid of uids) {
          checkMailSignal(signal);
          const message = byUid.get(uid);
          if (!message) {
            results.push({ uid, status: "failed", reason: "not_found" });
          } else if (!includeBody) {
            results.push({ uid, status: "success", reason: null, summary: normalizeSummary(message) });
          } else {
            try {
              const { summary, cc, text, html, attachments, truncated } = await readMessage(client, message, budget);
              results.push({
                uid,
                status: "success",
                reason: null,
                summary,
                body: { cc, text, html, attachments, truncated },
              });
            } catch (error) {
              if (!(error instanceof MailProtocolError && error.kind === "uid_not_found")) throw error;
              results.push({ uid, status: "failed", reason: "body_unavailable", summary: normalizeSummary(message) });
            }
          }
        }
        return { folder, uidValidity, results };
      });
    },
    async changeFolder(credential, change, signal) {
      return await withImapClient(config, deps, credential, (client) => changeFolder(client, change, signal));
    },
    async transfer(credential, batch, operation, target) {
      const readOnly = operation === "copy";
      return await withMailbox(config, deps, credential, batch.folder, readOnly, async (client, mailbox) => {
        const uidValidity = checkUidValidity(mailbox, batch.expectedUidValidity);
        if (!readOnly) requireWritable(mailbox);
        return await transferMessages(client, batch, uidValidity, operation, target);
      });
    },
    async updateFlags(credential, batch, flag, enabled) {
      return await withMailbox(config, deps, credential, batch.folder, false, async (client, mailbox) => {
        const uidValidity = checkUidValidity(mailbox, batch.expectedUidValidity);
        requireWritable(mailbox);
        const results = await updateFlags(client, batch, flag, enabled);
        return { folder: batch.folder, uidValidity, results };
      });
    },
    async fetchMessage(credential, folder, uid, options) {
      return await withMailbox(config, deps, credential, folder, true, async (client, mailbox) => {
        checkUidValidity(mailbox, options.expectedUidValidity);
        const metadata = await client.fetchOne(
          uid,
          {
            uid: true,
            envelope: true,
            flags: true,
            size: true,
            bodyStructure: true,
            // The IMAP envelope carries no thread headers, so a reply can only
            // continue the thread if they are fetched alongside it.
            headers: ["references", "in-reply-to"],
          },
          { uid: true },
        );
        if (!metadata) {
          requireSelectedMailbox(client);
          throw new MailProtocolError("uid_not_found", "Mail message UID does not exist in the selected folder.");
        }

        return await readMessage(client, metadata, options.maxBytes);
      });
    },
    async downloadAttachment(credential, folder, uid, attachmentId) {
      return await withMailbox(config, deps, credential, folder, true, async (client) => {
        const downloaded = await downloadAttachmentPart(client, uid, attachmentId);
        const expectedSize = readInteger(downloaded.meta.expectedSize);
        const filename =
          readString(downloaded.meta.filename) ?? `${config.attachmentFallbackPrefix}-attachment-${attachmentId}`;
        const { filePath, cleanup } = await writeAsyncIterableToTempFile(
          downloaded.content,
          filename,
          `oomol-connect-${config.attachmentFallbackPrefix}-download-`,
        );
        return {
          attachmentId,
          filename,
          contentType: readString(downloaded.meta.contentType),
          size: expectedSize,
          filePath,
          cleanup,
        };
      });
    },
    async markSeen(credential, folder, uid) {
      await setSeen(credential, folder, uid, true);
    },
    async markUnseen(credential, folder, uid) {
      await setSeen(credential, folder, uid, false);
    },
    async moveMessage(credential, folder, uid, targetFolder) {
      await withMailbox(config, deps, credential, folder, false, async (client) => {
        const moved = await moveMessageToFolder(client, uid, targetFolder);
        if (!moved) {
          throw new MailProtocolError("uid_not_found", "Mail message UID does not exist in the selected folder.");
        }
      });
    },
    async deleteMessage(credential, folder, uid) {
      await withMailbox(config, deps, credential, folder, false, async (client) => {
        const deleted = await client.messageDelete([uid], { uid: true });
        if (!deleted) {
          throw new MailProtocolError("uid_not_found", "Mail message UID does not exist in the selected folder.");
        }
      });
    },
    async getFolderStatus(credential, folder) {
      return await withImapClient(config, deps, credential, async (client) => {
        const status = toRecord(
          await client.status(folder, {
            messages: true,
            recent: true,
            unseen: true,
            uidNext: true,
            uidValidity: true,
          }),
        );
        return {
          folder,
          messages: readInteger(status?.messages),
          recent: readInteger(status?.recent),
          unseen: readInteger(status?.unseen),
          uidNext: readInteger(status?.uidNext),
          uidValidity: readBigIntString(status?.uidValidity),
        };
      });
    },
  };
}

async function readMessage(
  client: ImapFlow,
  message: FetchMessageObject,
  maxBytes: number,
): Promise<MailFetchedMessage> {
  const selectedParts = selectBodyParts(message.bodyStructure, maxBytes);
  const bodyFetch =
    selectedParts.length === 0
      ? false
      : await client.fetchOne(
          message.uid,
          {
            bodyParts: selectedParts.map(({ part, maxLength }) => ({
              key: part.part,
              maxLength,
            })),
          },
          { uid: true },
        );
  if (selectedParts.length && !bodyFetch) {
    requireSelectedMailbox(client);
    throw new MailProtocolError("uid_not_found", "The message disappeared while reading its body.");
  }
  const parsedBody = await parseSelectedBodyParts(selectedParts, bodyFetch);

  return {
    summary: normalizeSummary(message),
    references: readReferences(toRecord(message)?.headers),
    cc: normalizeEnvelopeAddresses(message, "cc"),
    replyTo: normalizeEnvelopeAddresses(message, "replyTo"),
    text: parsedBody.text,
    html: parsedBody.html,
    attachments: collectAttachmentMetadata(message.bodyStructure),
    truncated: parsedBody.truncated,
  };
}

async function downloadAttachmentPart(client: ImapFlow, uid: number, attachmentId: string) {
  try {
    const download = await client.download(uid, attachmentId, {
      uid: true,
      maxBytes: mailAttachmentDownloadByteLimit,
    });
    if (!download.content) throw new MailProtocolError("uid_not_found", "Mail attachment not found.");
    return download;
  } catch (error) {
    if (isFolderMissingError(error)) {
      throw new MailProtocolError("uid_not_found", "Mail message UID does not exist in the selected folder.");
    }
    throw error;
  }
}

async function moveMessageToFolder(client: ImapFlow, uid: number, targetFolder: string) {
  try {
    return await client.messageMove([uid], targetFolder, { uid: true });
  } catch (error) {
    if (isFolderMissingError(error)) {
      throw new MailProtocolError("folder_not_found", "Mail folder does not exist.");
    }
    throw error;
  }
}

interface MailHostTarget {
  host: string;
  servername?: string;
  lookup?: LookupFunction;
}

async function pinMailHost(
  host: string,
  fieldName: string,
  config: MailProtocolConfig,
  deps: MailProtocolDependencies,
): Promise<MailHostTarget> {
  if (!config.enforceHostNetworkPolicy) {
    return { host };
  }

  const target = await resolveGuardedEgressTarget(`https://${host}`, {
    fieldName,
    createError: (message) => new MailProtocolError("blocked_host", message),
    createResolutionError: (message) => new MailProtocolError("network", message),
    allowPrivateNetwork: isPrivateNetworkAccessAllowed(),
    lookup: deps.lookup,
  });
  if (target.addresses.length === 0) {
    throw new MailProtocolError("network", `${fieldName} could not be resolved for validation.`);
  }
  return {
    host: target.url.hostname,
    servername: isIpAddress(target.url.hostname) ? undefined : target.url.hostname,
    lookup: createPinnedLookup(target.addresses),
  };
}

async function createSmtpTransport(
  config: MailProtocolConfig,
  deps: MailProtocolDependencies,
  credential: MailCredential,
): Promise<MailSmtpTransport> {
  const target = await pinMailHost(credential.smtpHost, "SMTP host", config, deps);
  const port = credential.smtpPort ?? mailSmtpPort;
  const secure = credential.smtpSecure ?? port === mailSmtpPort;
  const transportConfig = {
    host: target.host,
    servername: target.servername,
    port,
    getSocket:
      target.lookup || isCloudflareWorkerRuntime()
        ? createSmtpSocketFactory(target, port, secure, deps, config)
        : undefined,
    // Use implicit TLS on 465 or a provider's explicit TLS port (e.g. 994).
    // Other ports start in cleartext and upgrade, so STARTTLS is demanded rather than
    // taken opportunistically: nodemailer then aborts instead of sending the
    // password in the clear to a server that does not offer the upgrade. The
    // flag stays off for implicit TLS, where it would only make a server whose
    // EHLO fails unusable rather than falling back to HELO as before.
    secure,
    requireTLS: !secure,
    auth: {
      user: credential.email,
      pass: credential.authorizationCode,
    },
    connectionTimeout: mailConnectionTimeoutMs,
    greetingTimeout: mailConnectionTimeoutMs,
    socketTimeout: mailConnectionTimeoutMs,
  };

  return deps.createSmtpTransport
    ? deps.createSmtpTransport(transportConfig)
    : (nodemailer.createTransport(transportConfig as never) as MailSmtpTransport);
}

async function createImapClient(
  config: MailProtocolConfig,
  deps: MailProtocolDependencies,
  credential: MailCredential,
): Promise<MailImapClient> {
  const target = await pinMailHost(credential.imapHost, "IMAP host", config, deps);
  // A direct tls.connect({ lookup }) in workerd uses the resolved IP for
  // certificate verification. Wrap a pinned TCP socket instead, keeping
  // the original servername for the TLS handshake. No IMAP bytes are sent
  // until ImapFlow's implicit TLS connection is ready.
  const socket =
    target.lookup && isCloudflareWorkerRuntime()
      ? await openMailSocket(target, mailImapPort, false, deps).catch((error: unknown) => {
          throw mapLibraryError(error, config);
        })
      : undefined;
  const clientConfig = {
    host: target.host,
    servername: target.servername,
    tls: target.lookup ? { lookup: target.lookup, autoSelectFamily: true, socket } : undefined,
    port: mailImapPort,
    secure: true,
    auth: {
      user: credential.email,
      pass: credential.authorizationCode,
    },
    connectionTimeout: mailConnectionTimeoutMs,
    greetingTimeout: mailConnectionTimeoutMs,
    socketTimeout: mailConnectionTimeoutMs,
    logger: false,
  };

  try {
    if (deps.createImapClient) return deps.createImapClient(clientConfig);
    const client = new ImapFlow(clientConfig as ImapFlowOptions);
    // Socket errors also reject the pending command. Do not let an unhandled
    // EventEmitter error terminate the process before the caller can handle it.
    client.on("error", () => closeImapClient(client));
    return client;
  } catch (error) {
    socket?.destroy();
    throw error;
  }
}

function createSmtpSocketFactory(
  target: MailHostTarget,
  port: number,
  secure: boolean,
  deps: MailProtocolDependencies,
  config: MailProtocolConfig,
) {
  // Nodemailer's own resolver also replaces the host with an IP. For
  // provider-owned hosts let workerd open TLS by name. For pinned hosts
  // Nodemailer must negotiate TLS itself on the supplied TCP socket.
  const secured = secure && !target.lookup;
  return (
    _options: unknown,
    callback: (error: Error | null, options?: { connection: Socket; secured: boolean }) => void,
  ): void => {
    void openMailSocket(target, port, secured, deps).then(
      (connection) => callback(null, { connection, secured }),
      // No data can have been submitted before the socket was handed to Nodemailer.
      (error: unknown) => callback(mapLibraryError(error, config)),
    );
  };
}

function openMailSocket(
  target: MailHostTarget,
  port: number,
  secure: boolean,
  deps: MailProtocolDependencies,
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? connectTls({ host: target.host, port, servername: target.host })
      : (deps.connectSocket ?? connectSocket)({
          host: target.host,
          port,
          lookup: target.lookup,
          autoSelectFamily: true,
        });
    const ready = secure ? "secureConnect" : "connect";
    let settled = false;

    const finish = (error?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.removeListener(ready, onConnect);
      socket.removeListener("error", onError);
      socket.removeListener("timeout", onTimeout);
      socket.setTimeout(0);
      if (error) reject(error);
      else resolve(socket);
    };
    const onConnect = (): void => {
      // workerd cannot hand a socket to TLS while a read is pending.
      if (!secure && isCloudflareWorkerRuntime()) socket.pause();
      finish();
    };
    const onError = (error: Error): void => finish(error);
    const onTimeout = (): void => {
      const error = Object.assign(new Error("Connection timeout"), {
        timeoutType: "CONNECT_TIMEOUT",
        code: "ETIMEDOUT",
      });
      socket.destroy();
      finish(error);
    };

    socket.once(ready, onConnect);
    socket.once("error", onError);
    socket.once("timeout", onTimeout);
    socket.setTimeout(mailConnectionTimeoutMs);
  });
}

function closeImapClient(client: MailImapClient) {
  try {
    client.close?.();
  } catch {
    // Never replace the original result (especially confirmed SMTP acceptance)
    // or command error with a second error from a broken socket.
  }
}

async function withImapClient<T>(
  config: MailProtocolConfig,
  deps: MailProtocolDependencies,
  credential: MailCredential,
  callback: (client: ImapFlow) => Promise<T>,
) {
  const client = await createImapClient(config, deps, credential);
  let connected = false;
  try {
    await client.connect();
    connected = true;
    return await callback(client as ImapFlow);
  } catch (error) {
    throw mapLibraryError(error, config);
  } finally {
    if (connected) {
      try {
        await client.logout();
      } catch {
        closeImapClient(client);
      }
    } else {
      closeImapClient(client);
    }
  }
}

async function withMailbox<T>(
  config: MailProtocolConfig,
  deps: MailProtocolDependencies,
  credential: MailCredential,
  folder: string,
  /** `true` opens the mailbox with EXAMINE; reads never set \Seen anyway because imapflow always uses BODY.PEEK. */
  readOnly: boolean,
  callback: (client: ImapFlow, mailbox: MailboxObject) => Promise<T>,
) {
  return await withImapClient(config, deps, credential, async (client) => {
    let mailbox: MailboxObject;
    try {
      mailbox = await client.mailboxOpen(folder, { readOnly });
    } catch (error) {
      if (isFolderMissingError(error)) {
        throw new MailProtocolError("folder_not_found", "Mail folder does not exist.");
      }
      throw error;
    }

    return await callback(client, mailbox);
  });
}

function createSearchQuery(criteria: MailSearchCriteria): SearchObject {
  const query: SearchObject = {};
  if (criteria.unseen === true) {
    query.seen = false;
  }
  if (criteria.from) {
    query.from = criteria.from;
  }
  if (criteria.to) {
    query.to = criteria.to;
  }
  if (criteria.subject) {
    query.subject = criteria.subject;
  }
  if (criteria.text) {
    query.body = criteria.text;
  }
  if (criteria.since) {
    query.since = criteria.since;
  }
  if (criteria.before) {
    query.before = criteria.before;
  }

  return Object.keys(query).length === 0 ? { all: true } : query;
}

async function searchUidsInMailbox(client: ImapFlow, criteria: MailSearchCriteria) {
  const result = await client.search(createSearchQuery(criteria), { uid: true });
  return !result ? [] : result.filter((uid) => Number.isInteger(uid) && uid > 0);
}

async function fetchMetadata(client: ImapFlow, uids: number[]) {
  const messages = await client.fetchAll(
    [...uids],
    { uid: true, envelope: true, flags: true, size: true, bodyStructure: true },
    { uid: true },
  );
  requireSelectedMailbox(client);
  // A later flags-only FETCH for the same UID must not erase the envelope or body structure.
  const byUid = new Map<number, FetchMessageObject>();
  for (const message of messages) {
    const previous = byUid.get(message.uid);
    byUid.set(message.uid, previous ? { ...previous, ...message } : message);
  }
  return byUid;
}

async function fetchSummariesInMailbox(client: ImapFlow, uids: number[]) {
  if (uids.length === 0) {
    return [];
  }

  const byUid = await fetchMetadata(client, uids);
  return uids.flatMap((uid) => {
    const message = byUid.get(uid);
    return message ? [normalizeSummary(message)] : [];
  });
}

function pageUids(uids: number[], limit: number, beforeUid: number | undefined) {
  const sorted = [...uids].sort((left, right) => right - left);
  const filtered = beforeUid === undefined ? sorted : sorted.filter((uid) => uid < beforeUid);
  const pageProbe = filtered.slice(0, limit + 1);
  const returnedUids = pageProbe.slice(0, limit);
  const lastReturnedUid = returnedUids.at(-1) ?? null;
  return {
    returnedUids,
    nextBeforeUid: pageProbe.length > limit ? lastReturnedUid : null,
  };
}

function normalizeMailbox(value: unknown): MailFolder {
  const record = toRecord(value);
  const delimiter = readString(record?.delimiter);
  const path = readString(record?.path) ?? readString(record?.name) ?? "";
  return {
    path,
    name: readString(record?.name) ?? lastPathSegment(path, delimiter),
    delimiter,
    flags: normalizeStringArray(record?.flags),
    specialUse: readString(record?.specialUse),
  };
}

/**
 * Read the Message-IDs that seed a reply's `References` header.
 *
 * Header fields fold across lines, so continuations are joined before reading
 * them. RFC 5322 uses a single `In-Reply-To` value when `References` is absent.
 */
function readReferences(value: unknown): string[] {
  const raw =
    value instanceof Uint8Array ? new TextDecoder().decode(value) : typeof value === "string" ? value : undefined;
  if (!raw) {
    return [];
  }

  const lines = raw.replaceAll(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
  const referencesLine = lines.find((line) => /^references:/i.test(line));
  if (referencesLine) {
    return referencesLine.slice(referencesLine.indexOf(":") + 1).match(/<[^>]+>/g) ?? [];
  }

  const inReplyToLine = lines.find((line) => /^in-reply-to:/i.test(line));
  const inReplyTo = inReplyToLine?.slice(inReplyToLine.indexOf(":") + 1).match(/<[^>]+>/g) ?? [];
  return inReplyTo.length === 1 ? inReplyTo : [];
}

function normalizeSummary(value: unknown): MailSummary {
  const record = toRecord(value);
  const envelope = toRecord(record?.envelope);
  const uid = readPositiveInteger(record?.uid);
  const flags = normalizeStringArray(record?.flags);
  return {
    uid,
    messageId: readString(envelope?.messageId),
    subject: readString(envelope?.subject),
    from: normalizeEnvelopeAddresses(value, "from")[0] ?? null,
    to: normalizeEnvelopeAddresses(value, "to"),
    date: normalizeDate(envelope?.date ?? record?.internalDate),
    flags,
    seen: hasMailFlag(flags, "\\Seen"),
    hasAttachments: collectAttachmentMetadata(record?.bodyStructure).length > 0,
    size: readInteger(record?.size),
  };
}

function normalizeEnvelopeAddresses(value: unknown, key: "from" | "to" | "cc" | "bcc" | "replyTo"): MailAddress[] {
  const envelope = toRecord(toRecord(value)?.envelope);
  return normalizeAddressList(envelope?.[key]);
}

function normalizeAddressList(value: unknown): MailAddress[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((item) => {
    const address = normalizeAddress(item);
    return address.name || address.email ? [address] : [];
  });
}

function normalizeAddress(value: unknown): MailAddress {
  const record = toRecord(value);
  return {
    name: readString(record?.name),
    email: readString(record?.address) ?? readString(record?.email),
  };
}

function collectBodyParts(bodyStructure: unknown, isRoot = true): BodyPart[] {
  const record = toRecord(bodyStructure);
  if (!record) {
    return [];
  }

  const childNodes = record.childNodes;
  const childParts = Array.isArray(childNodes) ? childNodes.flatMap((child) => collectBodyParts(child, false)) : [];
  const type = readString(record.type)?.toLowerCase();
  // IMAP addresses a single-part root as section 1; ImapFlow leaves its part unset.
  const part = readString(record.part) ?? (isRoot ? "1" : null);
  if (!type || !part || !type.startsWith("text/") || isAttachment(record)) {
    return childParts;
  }

  return [
    ...childParts,
    {
      part,
      type,
      parameters: normalizeStringRecord(record.parameters),
      encoding: readString(record.encoding),
      size: readInteger(record.size),
    },
  ];
}

function collectAttachmentMetadata(bodyStructure: unknown, isRoot = true): MailAttachment[] {
  const record = toRecord(bodyStructure);
  if (!record) {
    return [];
  }

  const childNodes = record.childNodes;
  const childAttachments = Array.isArray(childNodes)
    ? childNodes.flatMap((child) => collectAttachmentMetadata(child, false))
    : [];
  if (!isAttachment(record)) {
    return childAttachments;
  }

  const parameters = normalizeStringRecord(record.parameters);
  const dispositionParameters = normalizeStringRecord(record.dispositionParameters);
  // A single-part message is section 1 even when it has a Content-ID.
  const attachmentId = readString(record.part) ?? (isRoot && !Array.isArray(childNodes) ? "1" : readString(record.id));
  if (!attachmentId) {
    return childAttachments;
  }

  return [
    ...childAttachments,
    {
      attachmentId,
      filename: dispositionParameters.filename ?? parameters.name ?? null,
      contentType: readString(record.type),
      size: readInteger(record.size),
      contentId: readString(record.id),
    },
  ];
}

async function writeAsyncIterableToTempFile(content: AsyncIterable<unknown>, name: string, prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const filePath = join(directory, `${randomUUID()}-${sanitizeTempFileName(name)}`);

  try {
    await pipeline(Readable.from(content), createWriteStream(filePath));
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  return {
    filePath,
    cleanup: async () => {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    },
  };
}

function isAttachment(record: Record<string, unknown>) {
  const disposition = readString(record.disposition)?.toLowerCase();
  const parameters = normalizeStringRecord(record.parameters);
  const dispositionParameters = normalizeStringRecord(record.dispositionParameters);
  return disposition === "attachment" || dispositionParameters.filename !== undefined || parameters.name !== undefined;
}

function selectBodyParts(bodyStructure: MessageStructureObject | undefined, maxBytes: number) {
  const parts = collectBodyParts(bodyStructure);
  let remaining = maxBytes;
  let truncated = false;
  const selected: Array<{ part: BodyPart; maxLength: number; truncatedBeforeFetch: boolean }> = [];

  for (const part of parts) {
    if (remaining <= 0) {
      truncated = true;
      continue;
    }

    const maxLength = Math.min(part.size ?? remaining, remaining);
    remaining -= maxLength;
    selected.push({
      part,
      maxLength,
      truncatedBeforeFetch: part.size !== null && part.size > maxLength,
    });
  }

  if (truncated) {
    return selected.map((item) => ({ ...item, truncatedBeforeFetch: true }));
  }

  return selected;
}

async function parseSelectedBodyParts(
  selectedParts: Array<{ part: BodyPart; maxLength: number; truncatedBeforeFetch: boolean }>,
  bodyFetch: unknown,
): Promise<{ text: string | null; html: string | null; truncated: boolean }> {
  const bodyParts = toRecord(bodyFetch)?.bodyParts;
  const buffers = bodyParts instanceof Map ? bodyParts : new Map<string, Buffer>();
  let text: string | null = null;
  let html: string | null = null;
  let truncated = selectedParts.some((item) => item.truncatedBeforeFetch);

  for (const { part } of selectedParts) {
    const content = buffers.get(part.part);
    if (!content) {
      if (part.size !== 0) truncated = true;
      continue;
    }
    if (part.size !== null && content.length < part.size) {
      truncated = true;
    }

    const parsed = await simpleParser(createBodyPartSource(part, content), {
      skipHtmlToText: true,
      skipTextToHtml: true,
      skipTextLinks: true,
      skipImageLinks: true,
    });
    if (part.type === "text/plain" && parsed.text) {
      text = appendBody(text, parsed.text);
    }
    if (part.type === "text/html" && typeof parsed.html === "string") {
      html = appendBody(html, parsed.html);
    }
  }

  return { text, html, truncated };
}

function createBodyPartSource(part: BodyPart, content: Buffer) {
  const headers = [
    `Content-Type: ${formatContentType(part)}`,
    ...(part.encoding ? [`Content-Transfer-Encoding: ${part.encoding}`] : []),
  ];
  return Buffer.concat([Buffer.from(`${headers.join("\r\n")}\r\n\r\n`), content]);
}

function formatContentType(part: BodyPart) {
  const parameters = Object.entries(part.parameters).map(
    ([key, value]) => `; ${key}="${value.split('"').join('\\"')}"`,
  );
  return `${part.type}${parameters.join("")}`;
}

function appendBody(current: string | null, next: string) {
  return current ? `${current}\n\n${next}` : next;
}

function mapLibraryError(error: unknown, config: MailProtocolConfig): MailProtocolError {
  if (error instanceof MailProtocolError) {
    return error;
  }

  const message = error instanceof Error ? error.message : `${config.displayName} protocol error.`;
  const code = readString(toRecord(error)?.code);
  const lowerMessage = message.toLowerCase();

  if (isAuthError(error, code, lowerMessage)) {
    return new MailProtocolError("auth", message);
  }
  if (isTimeoutError(code, lowerMessage)) {
    return new MailProtocolError("timeout", message);
  }
  if (isNetworkError(code)) {
    return new MailProtocolError("network", message);
  }

  return new MailProtocolError("provider", message);
}

function isAuthError(error: unknown, code: string | null, lowerMessage: string) {
  return (
    toRecord(error)?.authenticationFailed === true ||
    code === "EAUTH" ||
    code === "AUTHENTICATIONFAILED" ||
    lowerMessage.includes("authentication") ||
    lowerMessage.includes("invalid login") ||
    lowerMessage.includes("login failed")
  );
}

function isTimeoutError(code: string | null, lowerMessage: string) {
  return (
    code === "ETIMEDOUT" ||
    code === "Timeout" ||
    code === "LockTimeout" ||
    lowerMessage.includes("timed out") ||
    lowerMessage.includes("timeout")
  );
}

function isNetworkError(code: string | null) {
  return ["ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "ESOCKET"].includes(
    code ?? "",
  );
}

function isFolderMissingError(error: unknown) {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  const code = readString(toRecord(error)?.code);
  return (
    code === "NONEXISTENT" ||
    code === "NotFound" ||
    message.includes("not found") ||
    message.includes("does not exist") ||
    message.includes("nonexistent")
  );
}

function normalizeStringArray(value: unknown): string[] {
  if (value instanceof Set) {
    return Array.from(value).filter((item): item is string => typeof item === "string");
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  return [];
}

function normalizeStringRecord(value: unknown): Record<string, string> {
  const record = toRecord(value);
  if (!record) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(record).flatMap(([key, item]) => (typeof item === "string" ? [[key, item]] : [])),
  );
}

function normalizeDate(value: unknown): string | null {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value !== "string") {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readInteger(value: unknown): number | null {
  return Number.isInteger(value) ? (value as number) : null;
}

function readBigIntString(value: unknown): string | null {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Number.isInteger(value)) {
    return String(value);
  }
  return readString(value);
}

function readPositiveInteger(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function lastPathSegment(path: string, delimiter: string | null) {
  const parts = delimiter ? path.split(delimiter) : [path];
  return parts.at(-1) ?? path;
}
