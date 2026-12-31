import type { MailActionName } from "../../mail/imap-smtp/actions.ts";
import type { MailCredential, MailProtocol } from "../../mail/imap-smtp/protocol.ts";

import assert from "node:assert/strict";
import { executeMailAction } from "../../mail/imap-smtp/runtime.ts";
import { genericImapRuntimeConfig } from "../../providers/generic_imap/config.ts";

export async function checkMailManagement(protocol: MailProtocol, credential: MailCredential): Promise<void> {
  const run = async (action: MailActionName, input: Record<string, unknown>) => {
    const response = await executeMailAction(action, input, {
      config: { ...genericImapRuntimeConfig, readCredential: () => credential },
      values: {},
      fetcher: async () => {
        throw new Error("Unexpected HTTP request");
      },
      protocol,
    });
    return response as Record<string, unknown>;
  };
  const folder = "Projects";
  assert.equal((await run("create_folder", { folder })).created, true);
  assert.equal((await run("rename_folder", { folder, newFolder: "Done" })).newFolder, "Done");
  assert.equal((await run("delete_folder", { folder: "Done", expectedUidValidity: "42" })).deleted, true);

  const batch = async (action: MailActionName, uids: number[], options: Record<string, unknown> = {}) => {
    const { results } = await run(action, { uids, expectedUidValidity: "42", ...options });
    assert.ok(Array.isArray(results));
    assert.deepEqual(
      results.map((item) => [item.uid, item.status]),
      uids.map((uid) => [uid, "success"]),
      action,
    );
    return results;
  };
  const messages = await batch("batch_get_emails", [2, 1], { includeBody: true });
  assert.equal(messages[0].body.text, "Hello");
  await batch("batch_mark_emails_read", [1, 2]);
  await batch("batch_mark_emails_unread", [1, 2]);
  assert.equal((await run("set_email_flag", { uid: 1, flagged: true })).flagged, true);
  await batch("batch_copy_emails", [1], { targetFolder: "Archive" });
  await batch("batch_move_emails", [3], { targetFolder: "Archive" });
  await batch("batch_trash_emails", [2]);
  const save = async () => {
    const result = await run("save_draft", {
      to: ["to@example.com"],
      bcc: ["blind@example.com"],
      text: "Hello",
      subject: "draft probe",
    });
    assert.equal(result.uid, 7);
    return { uid: result.uid, expectedUidValidity: result.uidValidity };
  };
  const ref = await save();
  assert.equal((await run("get_draft", ref)).text, "Hello");
  const sent = await run("send_draft", { ...ref, saveToSent: true });
  assert.equal(sent.delivery, "sent");
  assert.equal(sent.sentCopy, "saved");
  assert.equal(sent.cleanup, "removed");
  assert.deepEqual(sent.accepted, ["to@example.com", "blind@example.com"]);
  const discarded = await run("delete_draft", await save());
  assert.equal(discarded.targetFolder, "Trash");
  assert.deepEqual(discarded.results, [{ uid: 7, status: "success", reason: null, targetUid: 107 }]);
}
