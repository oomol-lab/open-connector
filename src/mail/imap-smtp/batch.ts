import type { ImapFlow, MailboxObject } from "imapflow";

import { hasCapability, normalizePath } from "imapflow/lib/tools";
import { maxImapUid } from "./config.ts";
import { requireDraftFlags } from "./drafts.ts";
import { checkMailSignal, MailProtocolError } from "./errors.ts";
import { hasMailFlag, requireSelectedMailbox, resolveFolder } from "./folders.ts";

export interface MailBatch {
  folder: string;
  uids: number[];
  expectedUidValidity?: string;
  signal?: AbortSignal;
}

export interface UidResult {
  uid: number;
  status: "success" | "failed" | "unknown";
  reason: string | null;
}

export interface BatchResult<T extends UidResult = UidResult> {
  folder: string;
  uidValidity: string | null;
  results: T[];
}

export function requireWritable(mailbox: Pick<MailboxObject, "readOnly">): void {
  if (mailbox.readOnly) throw new MailProtocolError("invalid_input", "The selected folder is read-only.");
}

// A successful UID STORE ignores UIDs that do not exist. Read back the
// requested flag, without replacing other flags or trusting a tagged OK.
export async function updateFlags(
  client: ImapFlow,
  batch: MailBatch,
  flag: "\\Seen" | "\\Flagged",
  enabled: boolean,
): Promise<UidResult[]> {
  const before = await fetchFlags(client, batch.uids);
  const changed = batch.uids.filter((uid) => before.has(uid) && hasMailFlag(before.get(uid), flag) !== enabled);
  checkMailSignal(batch.signal);
  let after: Map<number, Set<string> | undefined> | undefined;
  if (changed.length) {
    try {
      if (enabled) await client.messageFlagsAdd(changed, [flag], { uid: true });
      else await client.messageFlagsRemove(changed, [flag], { uid: true });
      after = await fetchFlags(client, changed);
    } catch {
      // The server may already have applied some or all of the STORE.
    }
  }
  return batch.uids.map((uid) => {
    if (!before.has(uid)) return { uid, status: "failed", reason: "not_found" };
    const flags = changed.includes(uid) ? after?.get(uid) : before.get(uid);
    if (!flags) return { uid, status: "unknown", reason: "unconfirmed" };
    if (hasMailFlag(flags, flag) !== enabled) return { uid, status: "failed", reason: "flag_unchanged" };
    return { uid, status: "success", reason: null };
  });
}

export async function fetchFlags(client: ImapFlow, uids: number[]): Promise<Map<number, Set<string> | undefined>> {
  const messages = await client.fetchAll([...uids], { uid: true, flags: true }, { uid: true });
  requireSelectedMailbox(client);
  return new Map(messages.map((message) => [message.uid, message.flags]));
}

interface TransferItem extends UidResult {
  targetUid: number | null;
}

export interface TransferResult extends BatchResult<TransferItem> {
  targetFolder: string;
  targetUidValidity: string | null;
}

export async function transferMessages(
  client: ImapFlow,
  batch: MailBatch,
  uidValidity: string | null,
  operation: "copy" | "move" | "trash" | "discard",
  target?: string,
): Promise<TransferResult> {
  const targetFolder = await resolveFolder(
    client,
    target,
    operation === "trash" || operation === "discard" ? "\\Trash" : undefined,
  );
  if (normalizePath(client, batch.folder) === targetFolder) {
    throw new MailProtocolError("invalid_input", "Source and destination folders must differ.");
  }
  const nativeMove = operation !== "copy" && hasCapability(client, "MOVE");
  const copyThenDelete = operation !== "copy" && !nativeMove;
  // ImapFlow emulates MOVE with COPY + DELETE. Without UIDPLUS that
  // DELETE would expunge unrelated messages marked by other clients.
  if (copyThenDelete && !hasCapability(client, "UIDPLUS")) {
    throw new MailProtocolError("invalid_input", "Safe moves require IMAP MOVE or UIDPLUS.");
  }

  const present = await fetchFlags(client, batch.uids);
  const selected = batch.uids.filter((uid) => present.has(uid));
  if (operation === "discard") {
    for (const uid of selected) requireDraftFlags(present.get(uid));
  }
  checkMailSignal(batch.signal);
  const mapped = new Map<number, number>();
  let targetUidValidity: string | null = null;
  let remaining: Map<number, Set<string> | undefined> | undefined;
  if (selected.length) {
    try {
      const response = nativeMove
        ? await client.messageMove(selected, targetFolder, { uid: true })
        : await client.messageCopy(selected, targetFolder, { uid: true });
      if (
        response &&
        response.uidValidity &&
        response.uidValidity > 0n &&
        response.uidValidity <= maxImapUid &&
        response.uidMap &&
        new Set(response.uidMap.values()).size === response.uidMap.size
      ) {
        targetUidValidity = String(response.uidValidity);
        for (const uid of selected) {
          const to = response.uidMap.get(uid);
          if (to && Number.isInteger(to) && to > 0 && to <= maxImapUid) mapped.set(uid, to);
        }
      }
      if (copyThenDelete && mapped.size && !batch.signal?.aborted && hasCapability(client, "UIDPLUS")) {
        const confirmed = [...mapped.keys()];
        if (await client.messageDelete(confirmed, { uid: true })) remaining = await fetchFlags(client, confirmed);
      }
    } catch {
      // Never retry a COPY, MOVE or EXPUNGE with an ambiguous outcome.
    }
  }
  const results = batch.uids.map((uid): TransferItem => {
    const targetUid = mapped.get(uid) ?? null;
    if (!present.has(uid)) return { uid, status: "failed", reason: "not_found", targetUid };
    if (!targetUid) return { uid, status: "unknown", reason: "destination_unconfirmed", targetUid };
    if (copyThenDelete && (!remaining || remaining.has(uid))) {
      return { uid, status: "unknown", reason: "copied_source_removal_unconfirmed", targetUid };
    }
    return { uid, status: "success", reason: null, targetUid };
  });
  return { folder: batch.folder, uidValidity, targetFolder, targetUidValidity, results };
}
