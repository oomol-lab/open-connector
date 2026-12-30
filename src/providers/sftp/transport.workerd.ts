import type { SftpConnectOptions, SftpTransport } from "./transport.ts";
import type { Credential, Sftp, SftpAttributes, SshSocket } from "@meitaim/ssh";

import {
  SftpError,
  SftpStatus,
  SshAuthenticationError,
  SshClient,
  SshTimeoutError,
  parsePrivateKey,
  plainHostKeyAlgorithms,
  sftpOverChannel,
} from "@meitaim/ssh";
import { Buffer } from "node:buffer";
import { posix } from "node:path";
import { Readable } from "node:stream";
import { providerInputError, providerResponseError } from "../provider-runtime.ts";

export async function connectSftp(options: SftpConnectOptions): Promise<SftpTransport> {
  const { credential, socket } = options;
  const credentials: Credential[] = [];
  if (credential.password) credentials.push({ password: credential.password });
  if (credential.privateKey) {
    try {
      credentials.push({ signer: parsePrivateKey(credential.privateKey, credential.passphrase) });
    } catch {
      // Decoder errors need not mention a key. Classify only the parse failure,
      // without exposing parser details or masking later transport failures.
      const error = Object.assign(new Error("Invalid SFTP private key or passphrase."), {
        level: "client-authentication",
      });
      options.onError(error);
      throw error;
    }
  }

  // The SSH client must never resolve the hostname or open a second socket.
  const pinned: SshSocket = {
    readable: Readable.toWeb(socket) as ReadableStream<Uint8Array>,
    write(bytes) {
      return new Promise((resolve, reject) => {
        socket.write(bytes, (error) => (error ? reject(error) : resolve()));
      });
    },
    async close() {
      socket.destroy();
    },
  };
  const ssh = await SshClient.connect(
    {
      host: credential.host,
      port: credential.port,
      username: credential.username,
      credentials,
      timeout: options.handshakeTimeoutMs,
      algorithms: { hostKey: plainHostKeyAlgorithms },
      verifyHostKey: (key) => options.verifyHostKey(key.blob),
    },
    async () => pinned,
  ).catch((error: unknown) => {
    if (error instanceof SshAuthenticationError) {
      options.onError(Object.assign(error, { level: "client-authentication" }));
    } else if (error instanceof SshTimeoutError) {
      options.onError(Object.assign(error, { level: "client-timeout" }));
    }
    throw error;
  });

  try {
    const channel = await ssh.session();
    await channel.startSubsystem("sftp");
    void channel.stderr.cancel().catch(() => undefined);
    const files = await sftpOverChannel({
      stdout: channel.stdout,
      write: (packet) => channel.write(withCreationMode(packet)),
      close: () => channel.close(),
    });
    return createTransport(files, ssh);
  } catch (error) {
    await ssh.close().catch(() => undefined);
    throw error;
  }
}

/**
 * The SFTP v3 channel receives one complete packet per write. @meitaim/ssh
 * 1.0.0 exposes EXCL but sends empty attributes on OPEN. Set the permissions
 * in that same request: a later chmod would expose new files and mutate
 * existing ones. Reject unexpected framing rather than sending a weaker OPEN.
 */
function withCreationMode(packet: Uint8Array): Uint8Array {
  const open = 3;
  const create = 0x08;
  const permissions = 0x04;
  const bytes = Buffer.from(packet.buffer, packet.byteOffset, packet.byteLength);
  if (bytes.length < 5 || bytes.readUInt32BE(0) !== bytes.length - 4) {
    throw providerResponseError("Unexpected outgoing SFTP packet framing.");
  }
  if (bytes[4] !== open) return packet;
  // uint32 length, byte type, uint32 id, string path, uint32 flags, ATTRS
  const flagsOffset = 13 + bytes.readUInt32BE(9);
  if (flagsOffset + 8 !== bytes.length || bytes.readUInt32BE(flagsOffset + 4) !== 0) {
    throw providerResponseError("Unexpected SFTP OPEN attributes.");
  }
  if (!(bytes.readUInt32BE(flagsOffset) & create)) return packet;
  const result = Buffer.alloc(bytes.length + 4);
  bytes.copy(result);
  result.writeUInt32BE(result.length - 4, 0);
  result.writeUInt32BE(permissions, flagsOffset + 4);
  result.writeUInt32BE(0o600, flagsOffset + 8);
  return result;
}

function createTransport(files: Sftp, ssh: SshClient): SftpTransport {
  return {
    cwd: () => files.realPath("."),
    async list(path) {
      return (await files.list(path)).map(({ name, attributes, longName }) => {
        // Some servers omit the mode in READDIR. Only use a Unix-style long
        // name for display; destructive operations still rely on LSTAT.
        const mode = /^[a-z-][rwxstST-]{9}/.exec(longName)?.[0];
        return {
          name,
          type: attributes.type === undefined ? (mode?.[0] ?? "?") : entryType(attributes),
          size: attributes.size ?? 0,
          modifyTime: attributes.modifiedAt?.getTime(),
          permissions: mode?.slice(1) ?? modeString(attributes.permissions),
        };
      });
    },
    async stat(path) {
      const attrs = await files.stat(path);
      return {
        isDirectory: attrs.type === "directory",
        isFile: attrs.type === "file",
        isSymbolicLink: attrs.type === "symlink",
        size: attrs.size ?? 0,
        mode: attrs.permissions ?? 0,
        modifyTime: attrs.modifiedAt?.getTime(),
        accessTime: attrs.accessedAt?.getTime(),
        uid: attrs.uid ?? -1,
        gid: attrs.gid ?? -1,
      };
    },
    exists: (path) => entryAt(files, path),
    read: (path) => files.readStream(path),
    async openUpload(path, overwrite) {
      const file = await files.open(path, { write: true, create: true, truncate: overwrite, exclusive: !overwrite });
      return async (body) => {
        let offset = 0;
        try {
          for await (const chunk of body) {
            await file.write(offset, chunk);
            offset += chunk.byteLength;
          }
        } catch (error) {
          await file.close().catch(() => undefined);
          throw error;
        }
        await file.close();
      };
    },
    delete: (path) => files.remove(path),
    mkdir: (path, recursive) => makeDirectory(files, path, recursive),
    rename: (from, to) => files.rename(from, to),
    rmdir: (path, recursive) => removeDirectory(files, path, recursive),
    async end() {
      try {
        await files.close();
      } finally {
        await ssh.close();
      }
    },
  };
}

function entryType(attrs: SftpAttributes): string {
  switch (attrs.type) {
    case "directory":
      return "d";
    case "symlink":
      return "l";
    case "file":
      return "-";
    default:
      return "?";
  }
}

function modeString(mode: number | undefined): string {
  if (mode === undefined) return "";
  const rights = [..."rwxrwxrwx"].map((bit, i) => (mode & (0o400 >> i) ? bit : "-"));
  if (mode & 0o4000) rights[2] = mode & 0o100 ? "s" : "S";
  if (mode & 0o2000) rights[5] = mode & 0o010 ? "s" : "S";
  if (mode & 0o1000) rights[8] = mode & 0o001 ? "t" : "T";
  return rights.join("");
}

async function entryAt(files: Sftp, path: string): Promise<string | false> {
  try {
    return entryType(await files.lstat(path));
  } catch (error) {
    if (error instanceof SftpError && error.code === SftpStatus.noSuchFile) return false;
    throw error;
  }
}

async function makeDirectory(files: Sftp, path: string, recursive: boolean): Promise<void> {
  if (recursive) {
    const parent = posix.dirname(path);
    if (parent !== path && parent !== ".") {
      // Match ssh2-sftp-client's recursive mkdir: LSTAT rejects a symlink parent.
      const type = await entryAt(files, parent);
      if (!type) await makeDirectory(files, parent, true);
      else if (type !== "d") throw providerInputError(`${parent} is not a directory.`);
    }
  }
  await files.makeDirectory(path);
}

async function removeDirectory(files: Sftp, path: string, recursive: boolean): Promise<void> {
  if (recursive) {
    const entries = await files.list(path);
    const prefix = path.endsWith("/") ? path : path + "/";
    let canonicalDirectory: string | undefined;
    // Validate the entire listing before deleting siblings. A backslash is a
    // legal POSIX filename character but a separator on some SFTP servers.
    for (const { name } of entries) {
      if (!name || name === "." || name === ".." || /[/\0]/.test(name)) {
        throw providerResponseError("Invalid SFTP directory entry.");
      }
      if (name.includes("\\")) {
        canonicalDirectory ??= await files.realPath(path);
        if ((await files.realPath(prefix + name)) !== posix.join(canonicalDirectory, name)) {
          throw providerResponseError("Ambiguous SFTP directory entry.");
        }
      }
    }
    for (const { name } of entries) {
      const child = prefix + name;
      // Never follow a symlink while removing a directory tree.
      if ((await entryAt(files, child)) === "d") await removeDirectory(files, child, true);
      else await files.remove(child);
    }
  }
  await files.removeDirectory(path);
}
