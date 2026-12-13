import type { Contact } from "@whiskeysockets/baileys";

import { jidNormalizedUser } from "@whiskeysockets/baileys";

interface SenderLabel {
  id: string;
  name: string | null;
}
interface Alias {
  lid: string;
  pn: string;
}

// A linked-device ID is opaque. Only WhatsApp can associate it with a phone number.
export function senderNames(
  observed: SenderLabel[],
  contacts: Map<string, string>,
  members: Contact[],
  aliases: Alias[],
): Array<{ id: string; name?: string; phone?: string }> {
  const phones = new Map(aliases.map(({ lid, pn }) => [jidNormalizedUser(lid), jidNormalizedUser(pn)]));
  for (const member of members) {
    const id = jidNormalizedUser(member.id);
    const lid = id.endsWith("@lid") ? id : member.lid;
    const pn = id.endsWith("@s.whatsapp.net") ? id : member.phoneNumber;
    if (lid && pn) phones.set(jidNormalizedUser(lid), jidNormalizedUser(pn));
    const name = member.name || member.notify || member.verifiedName || member.username;
    if (name && !contacts.has(id)) contacts.set(id, name);
  }
  const key = (id: string) => phones.get(id) || id;
  const names = new Map<string, Set<string>>();
  for (const { id, name } of observed) {
    const normalized = jidNormalizedUser(id);
    if (!name || name === id) continue;
    const k = key(normalized),
      labels = names.get(k) ?? new Set<string>();
    labels.add(name);
    names.set(k, labels);
  }
  const senders = [];
  for (const id of new Set(observed.map((s) => s.id))) {
    const normalized = jidNormalizedUser(id),
      pn = key(normalized);
    const labels = names.get(pn);
    const label = contacts.get(normalized) || contacts.get(pn) || (labels?.size === 1 ? [...labels][0] : undefined);
    const digits = /^([1-9][0-9]{1,14})@s\.whatsapp\.net$/.exec(pn)?.[1];
    const entry: { id: string; name?: string; phone?: string } = { id };
    if (label && label !== id && label !== pn) entry.name = label;
    if (digits) entry.phone = "+" + digits;
    if (entry.name || entry.phone) senders.push(entry);
  }
  return senders;
}
