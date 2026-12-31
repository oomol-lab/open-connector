import type { ImapFlow, ListResponse } from "imapflow";

import { specialUse } from "imapflow/lib/special-use";
import { normalizePath } from "imapflow/lib/tools";
import { checkMailSignal, MailProtocolError } from "./errors.ts";

const specialFlags = ["\\Inbox", "\\All", "\\Archive", "\\Drafts", "\\Flagged", "\\Junk", "\\Sent", "\\Trash"];

export function hasMailFlag(flags: Iterable<string> | undefined, flag: string): boolean {
  const key = flag.toLowerCase();
  for (const value of flags ?? []) if (value.toLowerCase() === key) return true;
  return false;
}

function selectable(entry: ListResponse) {
  return (
    !hasMailFlag(entry.flags, "\\Noselect") && !hasMailFlag(entry.flags, "\\NonExistent") && entry.listed !== false
  );
}

function roles(entry: ListResponse) {
  // ImapFlow assigns specialUse to one winner per role. Recheck each
  // remaining name so a second localized candidate cannot be hidden by that tie-breaker.
  const role = entry.specialUse ?? specialUse(true, { name: entry.name ?? entry.path, flags: entry.flags }).flag;
  return specialFlags.filter(
    (flag) =>
      hasMailFlag(entry.flags, flag) ||
      role?.toLowerCase() === flag.toLowerCase() ||
      (flag === "\\Inbox" && entry.path.toUpperCase() === "INBOX"),
  );
}

function declaresRole(entry: ListResponse, role: string) {
  return (
    hasMailFlag(entry.flags, role) ||
    (entry.specialUseSource === "extension" && entry.specialUse?.toLowerCase() === role.toLowerCase())
  );
}

// Name inference is a fallback. A selectable server-designated folder
// supersedes namesakes, but all server-declared folders stay protected.
function protectedRoles(entry: ListResponse, folders: ListResponse[]) {
  return roles(entry).filter(
    (role) =>
      role === "\\Inbox" ||
      declaresRole(entry, role) ||
      !folders.some((other) => selectable(other) && declaresRole(other, role)),
  );
}

function listedFolder(folders: ListResponse[], path: string) {
  const entry = folders.find((folder) => folder.path === path);
  if (!entry || !selectable(entry)) throw new MailProtocolError("folder_not_found", "The mailbox is not selectable.");
  return entry;
}

export async function resolveFolder(
  client: ImapFlow,
  path: string | undefined,
  role?: "\\Drafts" | "\\Trash" | "\\Sent",
): Promise<string> {
  const folders = await client.list();
  if (path !== undefined) {
    const entry = listedFolder(folders, normalizePath(client, path));
    if (role && protectedRoles(entry, folders).some((other) => other !== role)) {
      throw new MailProtocolError("invalid_input", "The selected folder has a conflicting special use.");
    }
    return entry.path;
  }
  // LIST can contain multiple mailboxes with the same SPECIAL-USE flag.
  // Prefer server declarations over an inferred localized name and never
  // guess a literal path or silently substitute INBOX.
  if (role) {
    const candidates = folders.filter((entry) => selectable(entry) && roles(entry).includes(role));
    const declared = candidates.filter((entry) => declaresRole(entry, role));
    const matches = declared.length ? declared : candidates;
    if (matches.length === 1 && matches[0] && roles(matches[0]).length === 1) return matches[0].path;
  }
  throw new MailProtocolError("invalid_input", "No unambiguous special folder. Supply its path from list_folders.");
}

// ImapFlow returns [] or undefined without sending FETCH once the selected
// mailbox is gone. Never use that absence as proof a UID was removed.
export function requireSelectedMailbox(client: ImapFlow): void {
  if (!client.usable || !client.mailbox)
    throw new MailProtocolError("network", "The IMAP session closed before the requested UIDs could be verified.");
}

export function checkUidValidity(mailbox: { uidValidity?: bigint }, expectedUidValidity?: string): string | null {
  const actual = mailbox?.uidValidity?.toString() ?? null;
  if (expectedUidValidity !== undefined) {
    if (!actual) throw new MailProtocolError("provider", "The mailbox did not report UIDVALIDITY.");
    if (actual !== expectedUidValidity) {
      throw new MailProtocolError(
        "uid_validity_mismatch",
        "Mailbox UIDVALIDITY changed. Refresh the message list before retrying.",
      );
    }
  }
  return actual;
}

export type FolderChange =
  | { operation: "create"; folder: string }
  | { operation: "rename"; folder: string; newFolder: string }
  | { operation: "delete"; folder: string; expectedUidValidity?: string };

export type FolderChangeResult =
  | { folder: string; created: boolean }
  | { folder: string; newFolder: string }
  | { folder: string; deleted: true };

function newPath(client: ImapFlow, path: string) {
  const normalized = normalizePath(client, path);
  const delimiter = client.namespace?.delimiter;
  if (
    normalized === "INBOX" ||
    (delimiter && (normalized.endsWith(delimiter) || normalized.includes(delimiter + delimiter)))
  ) {
    throw new MailProtocolError("invalid_input", "Provide a non-INBOX mailbox path without empty components.");
  }
  return normalized;
}

export async function changeFolder(
  client: ImapFlow,
  change: FolderChange,
  signal?: AbortSignal,
): Promise<FolderChangeResult> {
  checkMailSignal(signal);
  if (change.operation === "create") {
    const created = await client.mailboxCreate(newPath(client, change.folder));
    return { folder: created.path, created: created.created };
  }
  const folders = await client.list();
  const folder = normalizePath(client, change.folder);
  const entry = listedFolder(folders, folder);
  if (protectedRoles(entry, folders).length)
    throw new MailProtocolError("invalid_input", "INBOX and special-use folders are protected.");
  if (
    hasMailFlag(entry.flags, "\\HasChildren") ||
    folders.some(
      (other) => other.parentPath === folder || (entry.delimiter && other.path.startsWith(folder + entry.delimiter)),
    )
  ) {
    throw new MailProtocolError("invalid_input", "Only leaf folders may be renamed or deleted.");
  }

  if (change.operation === "rename") {
    const destination = newPath(client, change.newFolder);
    if (
      folders.some((other) => other.path === destination) ||
      (entry.delimiter && destination.startsWith(folder + entry.delimiter))
    ) {
      throw new MailProtocolError("invalid_input", "The new path must be unused and outside the source folder.");
    }
    checkMailSignal(signal);
    const renamed = await client.mailboxRename(folder, destination);
    return { folder: renamed.path, newFolder: renamed.newPath };
  }
  // DELETE has no atomic "if empty" variant. Query STATUS immediately
  // before deletion and fail closed on an omitted count or failed STATUS.
  const status = await client.status(folder, { messages: true, uidValidity: true });
  if (!status || status.messages === undefined)
    throw new MailProtocolError("provider", "Cannot confirm the folder is empty.");
  checkUidValidity(status, change.expectedUidValidity);
  if (status.messages !== 0) throw new MailProtocolError("invalid_input", "Only empty folders may be deleted.");
  checkMailSignal(signal);
  const deleted = await client.mailboxDelete(folder);
  return { folder: deleted.path, deleted: true };
}
