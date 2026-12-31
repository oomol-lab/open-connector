import { describe, expect, it, vi } from "vitest";
import { mailFixture } from "./test-mailbox.ts";

const mapped = {
  uidValidity: 701n,
  uidMap: new Map([
    [3, 70],
    [8, 71],
  ]),
};
const target = { path: "Archive", flags: new Set(["\\Archive"]) };
const trash = { path: "已删除", flags: new Set(["\\Trash"]) };
const input = { uids: [8, 3, 4, 17], targetFolder: "Archive", expectedUidValidity: "42" };
function transferFixture(caps: string[], folders: object[] = [target, trash]) {
  return mailFixture({
    capabilities: new Map(caps.map((name) => [name, true])),
    list: vi.fn(async () => folders),
    fetchAll: vi
      .fn()
      .mockResolvedValueOnce([3, 4, 8, 99].map((uid) => ({ uid, flags: new Set() })))
      .mockResolvedValue([]),
    messageMove: vi.fn().mockResolvedValue(mapped),
    messageCopy: vi.fn().mockResolvedValue(mapped),
    messageDelete: vi.fn().mockResolvedValue(true),
  });
}

describe("IMAP transfers", () => {
  it("issues only one native UID MOVE and reports partial mappings in input order", async () => {
    const { client, run } = transferFixture(["MOVE"]);
    await expect(run("batch_move_emails", input)).resolves.toMatchObject({
      uidValidity: "42",
      targetUidValidity: "701",
      targetFolder: "Archive",
      results: [
        { uid: 8, status: "success", targetUid: 71 },
        { uid: 3, status: "success", targetUid: 70 },
        { uid: 4, status: "unknown", targetUid: null },
        { uid: 17, status: "failed", reason: "not_found" },
      ],
    });
    expect(client.messageMove).toHaveBeenCalledExactlyOnceWith([8, 3, 4], "Archive", { uid: true });
    expect(client.messageCopy).not.toHaveBeenCalled();
    expect(client.messageDelete).not.toHaveBeenCalled();
  });

  it("limits fallback UID EXPUNGE to mapped source UIDs and verifies their disappearance", async () => {
    const { client, run } = transferFixture(["UIDPLUS"]);
    client.fetchAll.mockResolvedValueOnce([{ uid: 3, flags: new Set(["\\Deleted"]) }]);
    await expect(run("batch_trash_emails", { uids: input.uids })).resolves.toMatchObject({
      targetFolder: "已删除",
      results: [
        { uid: 8, status: "success" },
        { uid: 3, status: "unknown", reason: "copied_source_removal_unconfirmed", targetUid: 70 },
        { uid: 4, status: "unknown" },
        { uid: 17, status: "failed" },
      ],
    });
    expect(client.messageMove).not.toHaveBeenCalled();
    expect(client.messageCopy).toHaveBeenCalledExactlyOnceWith([8, 3, 4], "已删除", { uid: true });
    expect(client.messageDelete).toHaveBeenCalledExactlyOnceWith([8, 3], { uid: true });
  });

  it.each([false, {}, { uidValidity: 701n, uidMap: new Map([[99, 51]]) }])(
    "never removes originals after an unconfirmed copy",
    async (response) => {
      const { client, run } = transferFixture(["UIDPLUS"]);
      client.messageCopy.mockResolvedValueOnce(response);
      await expect(run("batch_move_emails", { ...input, uids: [3] })).resolves.toMatchObject({
        results: [{ uid: 3, status: "unknown" }],
      });
      expect(client.messageDelete).not.toHaveBeenCalled();
    },
  );

  it("does not remove two originals mapped to the same destination", async () => {
    const { client, run } = transferFixture(["UIDPLUS"]);
    client.messageCopy.mockResolvedValueOnce({
      uidValidity: 701n,
      uidMap: new Map([
        [8, 70],
        [3, 70],
      ]),
    });
    await run("batch_move_emails", input);
    expect(client.messageDelete).not.toHaveBeenCalled();
  });

  it("does not infer removal from an empty FETCH after the session closes", async () => {
    const { client, run } = transferFixture(["UIDPLUS"]);
    client.messageDelete.mockImplementationOnce(async () => {
      Object.assign(client, { usable: false, mailbox: false });
      return true;
    });
    await expect(run("batch_move_emails", { ...input, uids: [3] })).resolves.toMatchObject({
      results: [{ uid: 3, status: "unknown", reason: "copied_source_removal_unconfirmed", targetUid: 70 }],
    });
    expect(client.messageDelete).toHaveBeenCalledOnce();
  });

  it("refuses unsafe fallback before any mutation", async () => {
    const { client, run } = transferFixture([]);
    await expect(run("batch_move_emails", input)).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/UIDPLUS/),
    });
    expect(client.messageCopy).not.toHaveBeenCalled();
    expect(client.messageMove).not.toHaveBeenCalled();
    expect(client.messageDelete).not.toHaveBeenCalled();
  });

  it("allows UID COPY alone on old servers, without inventing a mapping", async () => {
    const { client, run } = transferFixture([]);
    client.messageCopy.mockResolvedValueOnce({});
    await expect(run("batch_copy_emails", { ...input, uids: [3] })).resolves.toMatchObject({
      targetUidValidity: null,
      results: [{ uid: 3, status: "unknown", targetUid: null }],
    });
    expect(client.mailboxOpen).toHaveBeenCalledWith("INBOX", { readOnly: true });
    expect(client.messageCopy).toHaveBeenCalledOnce();
    expect(client.messageDelete).not.toHaveBeenCalled();
  });

  it("uses rev2 implicit MOVE and prefers declared over inferred Trash paths", async () => {
    const { client, run } = transferFixture(
      ["IMAP4rev2"],
      [trash, { path: "Trash", specialUse: "\\Trash", specialUseSource: "name", flags: new Set() }],
    );
    await run("batch_trash_emails", { uids: [3] });
    expect(client.messageMove).toHaveBeenCalledExactlyOnceWith([3], trash.path, { uid: true });
  });

  it("requires an explicit path for ambiguous Trash, refusing INBOX, other roles and non-selectable folders", async () => {
    const { client, run } = transferFixture(
      ["MOVE"],
      [
        trash,
        { ...trash, path: "Bin" },
        target,
        { path: "INBOX", flags: new Set() },
        { path: "Old", flags: new Set(["\\Noselect"]) },
      ],
    );
    for (const trashFolder of [undefined, "inbox", "Archive", "Old", "missing"]) {
      await expect(run("batch_trash_emails", { uids: [3], trashFolder })).rejects.toMatchObject({ status: 400 });
    }
    expect(client.messageMove).not.toHaveBeenCalled();
    await run("batch_trash_emails", { uids: [3], trashFolder: "Bin" });
    expect(client.messageMove).toHaveBeenCalledExactlyOnceWith([3], "Bin", { uid: true });
  });

  it("allows an explicit ordinary destination whose inferred role is declared elsewhere", async () => {
    const ordinary = { path: "Sent", flags: new Set(), specialUse: "\\Sent", specialUseSource: "name" };
    const declared = { path: "Sent Items", flags: new Set(["\\Sent"]) };
    const { client, run } = transferFixture(["MOVE"], [ordinary, declared]);
    await expect(run("batch_trash_emails", { uids: [3], trashFolder: "Sent Items" })).rejects.toMatchObject({
      status: 400,
    });
    await run("batch_trash_emails", { uids: [3], trashFolder: "Sent" });
    expect(client.messageMove).toHaveBeenCalledExactlyOnceWith([3], "Sent", { uid: true });
  });

  it("accounts for matching names hidden by the LIST tie-breaker", async () => {
    const { client, run } = transferFixture(
      ["MOVE"],
      [
        { path: "Trash", name: "Trash", flags: new Set() },
        { path: "Bin", name: "Bin", flags: new Set(), specialUse: "\\Trash", specialUseSource: "name" },
      ],
    );
    await expect(run("batch_trash_emails", { uids: [3] })).rejects.toMatchObject({ status: 400 });
    expect(client.messageMove).not.toHaveBeenCalled();
    await run("batch_trash_emails", { uids: [3], trashFolder: "Trash" });
    expect(client.messageMove).toHaveBeenCalledExactlyOnceWith([3], "Trash", { uid: true });
  });

  it("rejects copying to the same canonical folder", async () => {
    const { client, run } = transferFixture(["MOVE"], [{ path: "INBOX", flags: new Set() }]);
    await expect(run("batch_copy_emails", { ...input, targetFolder: "inbox" })).rejects.toMatchObject({ status: 400 });
    expect(client.messageCopy).not.toHaveBeenCalled();
  });

  it("never replays a MOVE when the connection drops or the command fails", async () => {
    const { client, run } = transferFixture(["MOVE", "UIDPLUS"]);
    client.messageMove.mockRejectedValueOnce(new Error("lost connection"));
    await expect(run("batch_move_emails", { ...input, uids: [8] })).resolves.toMatchObject({
      results: [{ uid: 8, status: "unknown" }],
    });
    expect(client.messageMove).toHaveBeenCalledOnce();
    expect(client.messageCopy).not.toHaveBeenCalled();
    expect(client.messageDelete).not.toHaveBeenCalled();
  });
});
