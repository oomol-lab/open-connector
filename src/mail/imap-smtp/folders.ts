import type { ImapFlow, ListResponse } from "imapflow";

import { normalizePath } from "imapflow/lib/tools";
import { MailProtocolError } from "./errors.ts";

const specialFlags = ["\\Inbox", "\\All", "\\Archive", "\\Drafts", "\\Flagged", "\\Junk", "\\Sent", "\\Trash"];

function hasFlag(entry: ListResponse, flag: string) {
  return Array.from(entry.flags).some((value) => value.toLowerCase() === flag.toLowerCase());
}

function selectable(entry: ListResponse) {
  return !hasFlag(entry, "\\Noselect") && !hasFlag(entry, "\\NonExistent") && entry.listed !== false;
}

function roles(entry: ListResponse) {
  return specialFlags.filter(
    (flag) =>
      hasFlag(entry, flag) ||
      entry.specialUse?.toLowerCase() === flag.toLowerCase() ||
      (flag === "\\Inbox" && entry.path.toUpperCase() === "INBOX"),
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
    if (role && roles(entry).some((other) => other !== role)) {
      throw new MailProtocolError("invalid_input", "The selected folder has a conflicting special use.");
    }
    return entry.path;
  }
  // LIST can contain multiple mailboxes with the same SPECIAL-USE flag.
  // Prefer server declarations over an inferred localized name and never
  // guess a literal path or silently substitute INBOX.
  if (role) {
    const candidates = folders.filter((entry) => selectable(entry) && roles(entry).includes(role));
    const declared = candidates.filter((entry) => hasFlag(entry, role) || entry.specialUseSource === "extension");
    const matches = declared.length ? declared : candidates;
    if (matches.length === 1 && matches[0] && roles(matches[0]).length === 1) return matches[0].path;
  }
  throw new MailProtocolError("invalid_input", "No unambiguous special folder. Supply its path from list_folders.");
}
