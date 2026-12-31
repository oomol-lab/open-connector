import { describe, expect, it, vi } from "vitest";
import { mailFixture } from "./test-mailbox.ts";

const regular = { path: "Projects", delimiter: ".", flags: new Set<string>() };
const folder = regular.path;
function fixture(folders: object[] = [regular]) {
  return mailFixture({
    namespace: { prefix: "", delimiter: "." },
    list: async () => folders,
    status: vi.fn().mockResolvedValue({ messages: 0, uidValidity: 42n }),
    mailboxCreate: vi.fn(async (path: string) => ({ path, created: true })),
    mailboxRename: vi.fn(async (path: string, newPath: string) => ({ path, newPath })),
    mailboxDelete: vi.fn(async (path: string) => ({ path })),
  });
}

describe("mail folder management", () => {
  it("honors the namespace prefix, non-slash delimiter, Unicode names and already-existing result", async () => {
    const { client, run } = fixture();
    client.namespace.prefix = "INBOX.";
    const path = "INBOX.客户.项目";
    await expect(run("create_folder", { folder: "客户.项目" })).resolves.toEqual({ folder: path, created: true });
    expect(client.mailboxCreate).toHaveBeenCalledWith(path);
    client.mailboxCreate.mockResolvedValueOnce({ path, created: false });
    await expect(run("create_folder", { folder: path })).resolves.toEqual({ folder: path, created: false });
  });

  it("renames a leaf only to an unused, independent path", async () => {
    const { client, run } = fixture([regular, { ...regular, path: "Other" }]);
    for (const newFolder of ["inbox", "Other", "Projects", "Projects.Sub", "Projects.", "", "bad\r\npath"]) {
      await expect(run("rename_folder", { folder, newFolder })).rejects.toMatchObject({ status: 400 });
    }
    await expect(run("rename_folder", { folder, newFolder: "Done" })).resolves.toEqual({ folder, newFolder: "Done" });
    expect(client.mailboxRename).toHaveBeenCalledExactlyOnceWith(folder, "Done");
  });

  it.each([
    { ...regular, path: "Deleted", flags: new Set(["\\TRASH"]) },
    { ...regular, path: "Deleted", specialUse: "\\Trash", specialUseSource: "extension" },
  ])("lets an ordinary namesake be managed when the server designates another Trash", async (declared) => {
    const ordinary = { ...regular, path: "Trash", name: "Trash" };
    const { client, run } = fixture([declared, ordinary]);
    await expect(run("delete_folder", { folder: "Deleted" })).rejects.toMatchObject({ status: 400 });
    await expect(run("rename_folder", { folder: "Trash", newFolder: "Done" })).resolves.toMatchObject({
      newFolder: "Done",
    });
    expect(client.mailboxRename).toHaveBeenCalledExactlyOnceWith("Trash", "Done");
    expect(client.mailboxDelete).not.toHaveBeenCalled();
  });

  it.each(
    [
      [{ ...regular, path: "INBOX" }],
      [{ ...regular, path: "Trash", name: "Trash" }],
      [
        { ...regular, path: "Bin" },
        { ...regular, path: "Deleted", flags: new Set(["\\Trash", "\\Noselect"]) },
      ],
      [
        { ...regular, flags: new Set(["\\Trash"]) },
        { ...regular, path: "Other", flags: new Set(["\\Trash"]) },
      ],
      [{ ...regular, specialUse: "\\Drafts" }],
      [{ ...regular, flags: new Set(["\\Sent"]) }],
      [{ ...regular, flags: new Set(["\\NonExistent"]) }],
      [{ ...regular, flags: new Set(["\\HasChildren"]) }],
      [regular, { ...regular, path: "Projects.Active.June" }],
    ].map((folders) => ({ folders })),
  )("protects system folders and parents even with an incomplete hierarchy", async ({ folders }) => {
    const { client, run } = fixture(folders);
    const path = folders[0]?.path;
    await expect(run("rename_folder", { folder: path, newFolder: "New" })).rejects.toMatchObject({ status: 400 });
    await expect(run("delete_folder", { folder: path })).rejects.toMatchObject({ status: 400 });
    expect(client.mailboxRename).not.toHaveBeenCalled();
    expect(client.mailboxDelete).not.toHaveBeenCalled();
  });

  it.each([
    { result: false, status: 502 },
    { result: {}, status: 502 },
    { result: { messages: 1, uidValidity: 42n }, status: 400 },
    { result: { messages: 0, uidValidity: 41n }, status: 400 },
    { result: { messages: 0 }, status: 502 },
  ])("never deletes without a confirmed empty, matching mailbox", async ({ result, status }) => {
    const { client, run } = fixture();
    client.status.mockResolvedValueOnce(result);
    await expect(run("delete_folder", { folder, expectedUidValidity: "42" })).rejects.toMatchObject({ status });
    expect(client.mailboxDelete).not.toHaveBeenCalled();
  });

  it("checks STATUS, not SELECT, immediately before DELETE", async () => {
    const { client, run } = fixture();
    await expect(run("delete_folder", { folder, expectedUidValidity: "42" })).resolves.toEqual({
      folder,
      deleted: true,
    });
    expect(client.mailboxOpen).not.toHaveBeenCalled();
    expect(client.status).toHaveBeenCalledExactlyOnceWith(folder, { messages: true, uidValidity: true });
    expect(client.mailboxDelete).toHaveBeenCalledExactlyOnceWith(folder);
  });

  it("honors cancellation between STATUS and DELETE", async () => {
    const { client, run } = fixture();
    const controller = new AbortController();
    client.status.mockImplementationOnce(async () => {
      controller.abort();
      return { messages: 0 };
    });
    await expect(run("delete_folder", { folder }, controller.signal)).rejects.toMatchObject({ status: 504 });
    expect(client.mailboxDelete).not.toHaveBeenCalled();
  });
});
