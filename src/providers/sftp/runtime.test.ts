import type { TransitFileStore } from "../../core/types.ts";
import type { Socket } from "node:net";

import { Duplex } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { normalizeCredentialValues } from "../../core/credential-fields.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { provider } from "./definition.ts";
import { createSftpContext, sftpActionHandlers, validateSftpCredential } from "./runtime.ts";
import {
  chmodRequests,
  files,
  hiddenFromStat,
  homeDirectory,
  hostKeyFingerprint,
  privateKeyPassphrase,
  resetFiles,
  server,
  userKey,
} from "./test-server.ts";

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 as const }];

// Copy each write and deliver it on the next turn so ssh2 cannot re-enter
// the peer's handshake while it is still processing the previous packet.
function memorySocket(peer: () => Duplex): Socket {
  return new Duplex({
    read() {},
    write(chunk, _encoding, done) {
      const bytes = Buffer.from(chunk);
      setImmediate(() => {
        peer().push(bytes);
        done();
      });
    },
    final(done) {
      setImmediate(() => {
        peer().push(null);
        done();
      });
    },
  }) as Socket;
}

const dependencies = {
  lookup: publicLookup,
  connectSocket: vi.fn(() => {
    const client: Socket = memorySocket(() => peer);
    const peer: Socket = memorySocket(() => client);
    client.once("close", () => peer.destroy());
    server.injectSocket(peer);
    return client;
  }),
};

const values = { host: "sftp.example.com", username: "deploy", password: "correct-password" };

async function validatedContext(transitFiles?: TransitFileStore) {
  const validation = await validateSftpCredential(values, undefined, dependencies);
  return createSftpContext(values, validation.metadata ?? {}, transitFiles, undefined, dependencies);
}

describe("sftp credential validation", () => {
  it("uses an encrypted private key without trimming its passphrase", async () => {
    resetFiles();
    const auth = provider.auth[0]!;
    if (auth.type !== "custom_credential") throw new Error("Expected custom credentials");
    const credentials = normalizeCredentialValues({
      fields: auth.fields,
      values: {
        host: values.host,
        username: values.username,
        privateKey: userKey.private,
        passphrase: privateKeyPassphrase,
      },
      preserveSecrets: true,
      createError: (message) => new Error(message),
    });
    const validation = await validateSftpCredential(credentials, undefined, dependencies);
    const context = createSftpContext(credentials, validation.metadata!, undefined, undefined, dependencies);
    await expect(sftpActionHandlers.stat({ path: "notes.txt" }, context)).resolves.toMatchObject({ sizeBytes: 5 });
  });
  it.each([" correct-password ", "   "])("preserves password whitespace: %j", async (secret) => {
    resetFiles(secret);
    await expect(
      validateSftpCredential({ ...values, password: secret }, undefined, dependencies),
    ).resolves.toHaveProperty("metadata.hostKeyFingerprint", hostKeyFingerprint);
  });

  it("records the presented host key and the account identity", async () => {
    resetFiles();
    const result = await validateSftpCredential(values, undefined, dependencies);
    expect(result.metadata).toEqual({ hostKeyFingerprint });
    expect(result.profile).toEqual({ accountId: "deploy@sftp.example.com", displayName: "deploy@sftp.example.com" });
  });

  it("rejects a wrong password as a field error", async () => {
    resetFiles();
    await expect(
      validateSftpCredential({ ...values, password: "wrong" }, undefined, dependencies),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("authentication failed") });
  });

  it("rejects a server whose key differs from the configured fingerprint", async () => {
    resetFiles();
    await expect(
      validateSftpCredential({ ...values, hostKeyFingerprint: `SHA256:${"A".repeat(43)}` }, undefined, dependencies),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("does not match the pinned") });
  });

  it("refuses private targets before opening a socket", async () => {
    dependencies.connectSocket.mockClear();
    await expect(
      validateSftpCredential(values, undefined, {
        ...dependencies,
        lookup: async () => [{ address: "10.0.0.5", family: 4 as const }],
      }),
    ).rejects.toBeInstanceOf(ProviderRequestError);
    expect(dependencies.connectSocket).not.toHaveBeenCalled();
  });

  it("stops waiting for a stalled DNS lookup when the caller aborts", async () => {
    const controller = new AbortController();
    const pending = validateSftpCredential(values, controller.signal, {
      ...dependencies,
      lookup: () => new Promise(() => undefined),
    });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ status: 504 });
  });

  it("rejects hosts that carry a scheme or port", async () => {
    await expect(
      validateSftpCredential({ ...values, host: "sftp://sftp.example.com:22" }, undefined, dependencies),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("sftp actions", () => {
  it.each([0o600, 0o644, 0o755])("preserves existing permissions %i when overwriting", async (mode) => {
    resetFiles();
    files.set(`${homeDirectory}/notes.txt`, { kind: "file", data: Buffer.from("old"), mode });
    const file = new File(["replacement"], "notes.txt");
    const transitFiles: TransitFileStore = {
      maxBytes: 1024,
      async create() {
        throw new Error("Unexpected download");
      },
      async read() {
        return { file, sizeBytes: file.size, name: file.name, mimeType: file.type };
      },
      async delete() {
        return true;
      },
    };
    const context = await validatedContext(transitFiles);
    await sftpActionHandlers.upload_file({ path: "notes.txt", file: { fileId: "upload" }, overwrite: true }, context);
    expect(files.get(`${homeDirectory}/notes.txt`)).toEqual({ kind: "file", data: Buffer.from("replacement"), mode });
    expect(chmodRequests).toEqual([]);
  });

  it("refuses to execute when the server host key changed after validation", async () => {
    resetFiles();
    const context = createSftpContext(
      values,
      { hostKeyFingerprint: "B".repeat(43) },
      undefined,
      undefined,
      dependencies,
    );
    await expect(sftpActionHandlers.stat({ path: "notes.txt" }, context)).rejects.toMatchObject({ status: 401 });
  });

  it("refuses to execute without a recorded host key", () => {
    expect(() => createSftpContext(values, {}, undefined, undefined, dependencies)).toThrow(/host key/);
  });

  it("lists, inspects and reports missing paths", async () => {
    resetFiles();
    const context = await validatedContext();
    await expect(sftpActionHandlers.list_directory({ path: "." }, context)).resolves.toMatchObject({
      path: ".",
      truncated: false,
      entries: [
        { name: "notes.txt", path: "./notes.txt", type: "file", sizeBytes: 5, permissions: "rw-r--r--" },
        { name: "reports", path: "./reports", type: "directory", permissions: "rwxr-xr-x" },
      ],
    });
    await expect(sftpActionHandlers.list_directory({ path: ".", maxEntries: 1 }, context)).resolves.toMatchObject({
      truncated: true,
      entries: [{ name: "notes.txt" }],
    });
    await expect(sftpActionHandlers.stat({ path: "reports/q3.csv" }, context)).resolves.toMatchObject({
      type: "file",
      sizeBytes: 20,
      mode: "0644",
    });
    await expect(sftpActionHandlers.stat({ path: "missing.txt" }, context)).rejects.toMatchObject({ status: 404 });
  });

  it("uploads and downloads through transit files", async () => {
    resetFiles();
    const stored = new Map<string, File>();
    const transitFiles: TransitFileStore = {
      maxBytes: 1024,
      async create(file) {
        stored.set("download-1", file);
        return {
          fileId: "download-1",
          downloadUrl: "http://localhost/api/files/download-1",
          sizeBytes: file.size,
          name: file.name,
          mimeType: file.type,
        };
      },
      async read(fileId) {
        const file = new File(["uploaded body"], "upload.txt", { type: "text/plain" });
        if (fileId !== "upload-1") throw new Error("unknown file");
        return { file, sizeBytes: file.size, name: file.name, mimeType: file.type };
      },
      async delete() {
        return true;
      },
    };
    const context = await validatedContext(transitFiles);

    await expect(
      sftpActionHandlers.upload_file({ path: "notes.txt", file: { fileId: "upload-1" } }, context),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("already exists") });
    await expect(
      sftpActionHandlers.upload_file({ path: "reports/new.txt", file: { fileId: "upload-1" } }, context),
    ).resolves.toEqual({ path: "reports/new.txt", sizeBytes: 13, overwritten: false });
    expect(files.get(`${homeDirectory}/reports/new.txt`)).toEqual({
      kind: "file",
      data: Buffer.from("uploaded body"),
      mode: 0o600,
    });

    const download = await sftpActionHandlers.download_file({ path: "reports/q3.csv", mimeType: "text/csv" }, context);
    expect(download).toMatchObject({
      path: "reports/q3.csv",
      file: { name: "q3.csv", sizeBytes: 20, mimeType: "text/csv" },
    });
    await expect(stored.get("download-1")?.text()).resolves.toBe("quarter,total\nq3,42\n");

    await expect(sftpActionHandlers.download_file({ path: "reports" }, context)).rejects.toMatchObject({ status: 400 });
  });

  it("never truncates a file another client created after the existence check", async () => {
    resetFiles();
    const transitFiles: TransitFileStore = {
      maxBytes: 1024,
      async create() {
        throw new Error("create is not expected in this test");
      },
      async read() {
        const file = new File(["replacement"], "race.txt", { type: "text/plain" });
        return { file, sizeBytes: file.size, name: file.name, mimeType: file.type };
      },
      async delete() {
        return true;
      },
    };
    const racedPath = `${homeDirectory}/race.txt`;
    files.set(racedPath, { kind: "file", data: Buffer.from("first writer") });
    hiddenFromStat.add(racedPath);
    const context = await validatedContext(transitFiles);

    await expect(
      sftpActionHandlers.upload_file({ path: "race.txt", file: { fileId: "upload-1" } }, context),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("could not be created exclusively") });
    expect(files.get(racedPath)).toEqual({ kind: "file", data: Buffer.from("first writer") });
  });

  it("reports an upload as failed when the server rejects the final CLOSE", async () => {
    resetFiles();
    const transitFiles: TransitFileStore = {
      maxBytes: 1024,
      async create() {
        throw new Error("create is not expected in this test");
      },
      async read() {
        const file = new File(["body"], "close-fails.txt", { type: "text/plain" });
        return { file, sizeBytes: file.size, name: file.name, mimeType: file.type };
      },
      async delete() {
        return true;
      },
    };
    const context = await validatedContext(transitFiles);

    await expect(
      sftpActionHandlers.upload_file({ path: "close-fails.txt", file: { fileId: "upload-1" } }, context),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("SFTP server refused the request") });
  });

  it("keeps surrounding spaces in remote paths", async () => {
    resetFiles();
    files.set(`${homeDirectory}/notes.txt `, { kind: "file", data: Buffer.from("trailing space") });
    const context = await validatedContext();

    await expect(sftpActionHandlers.delete_file({ path: "notes.txt " }, context)).resolves.toEqual({
      path: "notes.txt ",
      deleted: true,
    });
    expect(files.has(`${homeDirectory}/notes.txt `)).toBe(false);
    expect(files.has(`${homeDirectory}/notes.txt`)).toBe(true);
    await expect(sftpActionHandlers.stat({ path: "" }, context)).rejects.toMatchObject({ status: 400 });
  });

  it("creates, renames and removes entries", async () => {
    resetFiles();
    const context = await validatedContext();

    await expect(sftpActionHandlers.create_directory({ path: "archive" }, context)).resolves.toEqual({
      path: "archive",
      created: true,
    });
    await expect(sftpActionHandlers.create_directory({ path: "archive" }, context)).rejects.toMatchObject({
      status: 400,
    });
    await expect(sftpActionHandlers.create_directory({ path: "archive", recursive: true }, context)).resolves.toEqual({
      path: "archive",
      created: false,
    });
    await expect(
      sftpActionHandlers.rename({ fromPath: "notes.txt", toPath: "archive/notes.txt" }, context),
    ).resolves.toEqual({ fromPath: "notes.txt", toPath: "archive/notes.txt" });
    expect(files.has(`${homeDirectory}/archive/notes.txt`)).toBe(true);

    await expect(sftpActionHandlers.delete_file({ path: "archive" }, context)).rejects.toMatchObject({ status: 400 });
    await expect(sftpActionHandlers.remove_directory({ path: "archive" }, context)).rejects.toMatchObject({
      status: 400,
    });
    await expect(sftpActionHandlers.delete_file({ path: "archive/notes.txt" }, context)).resolves.toEqual({
      path: "archive/notes.txt",
      deleted: true,
    });
    await expect(sftpActionHandlers.remove_directory({ path: "archive" }, context)).resolves.toEqual({
      path: "archive",
      removed: true,
    });
    files.set(homeDirectory + "/reports/a\\b.txt", { kind: "file", data: Buffer.from("test") });
    await expect(sftpActionHandlers.remove_directory({ path: "reports", recursive: true }, context)).resolves.toEqual({
      path: "reports",
      removed: true,
    });
    expect([...files.keys()].some((key) => key.startsWith(`${homeDirectory}/reports`))).toBe(false);
    await expect(sftpActionHandlers.delete_file({ path: "missing.txt" }, context)).rejects.toMatchObject({
      status: 404,
    });
  });
});
