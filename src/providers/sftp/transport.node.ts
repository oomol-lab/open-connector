import type { SftpConnectOptions, SftpTransport } from "./transport.ts";

import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import SftpClient from "ssh2-sftp-client";

export async function connectSftp(options: SftpConnectOptions): Promise<SftpTransport> {
  const { credential } = options;
  // The library logs unhandled connection events to the console by default.
  const client = new SftpClient("oomol-connect", { error() {}, end() {}, close() {} });
  client.on("error", options.onError);
  const channel = await client.connect({
    sock: options.socket,
    username: credential.username,
    password: credential.password,
    privateKey: credential.privateKey,
    passphrase: credential.passphrase,
    readyTimeout: options.handshakeTimeoutMs,
    hostVerifier: options.verifyHostKey,
  });
  return {
    cwd: () => client.cwd(),
    async list(path) {
      return (await client.list(path)).map(({ name, type, size, modifyTime, rights }) => ({
        name,
        type,
        size,
        modifyTime,
        permissions: listingPermissions(rights),
      }));
    },
    stat: (path) => client.stat(path),
    exists: (path) => client.exists(path),
    async read(path) {
      return Readable.toWeb(client.createReadStream(path)) as ReadableStream<Uint8Array>;
    },
    async openUpload(path, overwrite) {
      // A supplied handle bypasses the write stream's implicit chmod, preserving existing permissions.
      const handle = await new Promise<Buffer>((resolve, reject) => {
        channel.open(path, overwrite ? "w" : "wx", 0o600, (error, handle) => {
          if (error) reject(error);
          else resolve(handle);
        });
      });
      return async (body, signal) => {
        await pipeline(body, channel.createWriteStream(path, { handle }), { signal });
      };
    },
    delete: (path) => client.delete(path),
    mkdir: (path, recursive) => client.mkdir(path, recursive),
    rename: (from, to) => client.rename(from, to),
    rmdir: (path, recursive) => client.rmdir(path, recursive),
    end: () => client.end(),
  };
}

/** Rebuild the rwxr-xr-x string from the per-class rights the listing parsed out of the long name. */
function listingPermissions(rights: SftpClient.FileInfo["rights"]): string {
  return [rights.user, rights.group, rights.other]
    .map(
      (bits) => `${bits.includes("r") ? "r" : "-"}${bits.includes("w") ? "w" : "-"}${/[xsStT]/.exec(bits)?.[0] ?? "-"}`,
    )
    .join("");
}
