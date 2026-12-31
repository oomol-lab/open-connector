import type { Attributes, Connection, SFTPWrapper } from "ssh2";

import { createHash } from "node:crypto";
import { posix } from "node:path";
import ssh2 from "ssh2";

const { Server, utils } = ssh2;
const { STATUS_CODE, OPEN_MODE } = utils.sftp;

export const homeDirectory = "/home/deploy";

type MemoryNode = ({ kind: "dir" } | { kind: "file"; data: Buffer }) & {
  mode?: number;
  canonicalPath?: string;
  longname?: string;
};

export const privateKeyPassphrase = " private key passphrase ";
// Fixed test-only keys avoid ssh2 key generation stripping leading Ed25519 zero bytes.
// https://github.com/mscdex/ssh2/issues/1513
export const userKey: { public: string; private: string } = {
  public: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL4i1jGn28zfPB6yvp9T0+wDZIB1ZLr01nGSGtaOAFMd",
  private: `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jYmMAAAAGYmNyeXB0AAAAGAAAABDS
pKtRDGPxTFRRNgJLYUEAAAAAEAAAAAEAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIL4i
1jGn28zfPB6yvp9T0+wDZIB1ZLr01nGSGtaOAFMdAAAAkJNaQcATks2xZrHBkDEX
sOnvwy7yrzL7Qm4JgSEMHNLeZ5g89SiEB/piw9Aqzgsv07xpI9Y0QDKbPIJyARio
WQXCvBhdSKXu78oQxk/msdG1RKDyJpXok+Pli+nMCplTzOD5xvjQTE9EzgkB7t5z
AQPYy8OaDV9iiWvl7E3lYbWB5a31MeeJCA2p5W3Rm/anRg==
-----END OPENSSH PRIVATE KEY-----
`,
};
const hostKey = {
  public: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKOAQEXVXs2zC6jqpOj1w3prU9Mq7BfQxSLxcrjYOSl4",
  private: `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtz
c2gtZWQyNTUxOQAAACCjgEBF1V7Nswuo6qTo9cN6a1PTKuwX0MUi8XK42DkpeAAA
AIhlaKQGZWikBgAAAAtzc2gtZWQyNTUxOQAAACCjgEBF1V7Nswuo6qTo9cN6a1PT
KuwX0MUi8XK42DkpeAAAAED/eewq27yCr2x1g2Q/Rts6FDoTrACzFPO1Gb+1lNi4
kaOAQEXVXs2zC6jqpOj1w3prU9Mq7BfQxSLxcrjYOSl4AAAAAAECAwQF
-----END OPENSSH PRIVATE KEY-----
`,
};
export const hostKeyFingerprint: string = fingerprintOf(hostKey.public);

export const server: ssh2.Server = new Server({ hostKeys: [hostKey.private] }, serveClient);
export let files: Map<string, MemoryNode>;
/** Paths STAT and LSTAT report as missing, as if another client created them right after the check. */
export let hiddenFromStat: Set<string>;
let password = "correct-password";
export let chmodRequests: number[] = [];

export function resetFiles(expectedPassword = "correct-password"): void {
  hiddenFromStat = new Set();
  password = expectedPassword;
  chmodRequests = [];
  files = new Map<string, MemoryNode>([
    ["/", { kind: "dir" }],
    ["/home", { kind: "dir" }],
    [homeDirectory, { kind: "dir" }],
    [`${homeDirectory}/reports`, { kind: "dir" }],
    [`${homeDirectory}/reports/q3.csv`, { kind: "file", data: Buffer.from("quarter,total\nq3,42\n") }],
    [`${homeDirectory}/notes.txt`, { kind: "file", data: Buffer.from("hello") }],
  ]);
}

/** OpenSSH-style unpadded base64 SHA-256 of a public key blob. */
function fingerprintOf(publicKey: string): string {
  const parsed = utils.parseKey(publicKey);
  if (parsed instanceof Error) throw parsed;
  const key = Array.isArray(parsed) ? parsed[0]! : parsed;
  return createHash("sha256").update(key.getPublicSSH()).digest("base64").replace(/=+$/, "");
}

function serveClient(client: Connection): void {
  client.on("error", () => undefined);
  client.on("authentication", (context) => {
    if (context.method === "password" && context.username === "deploy" && context.password === password) {
      context.accept();
      return;
    }
    if (
      context.method === "publickey" &&
      context.username === "deploy" &&
      context.key.data.equals(Buffer.from(userKey.public.split(" ")[1]!, "base64"))
    ) {
      context.accept();
      return;
    }
    context.reject(["password", "publickey"]);
  });
  client.on("ready", () => {
    client.on("session", (accept) => {
      accept().on("sftp", (acceptSftp) => serveSftp(acceptSftp()));
    });
  });
}

/** Serve a minimal in-memory filesystem rooted at the deploy user's home directory. */
function serveSftp(sftp: SFTPWrapper): void {
  const handles = new Map<number, { path: string; listed?: boolean; flags?: number }>();
  let nextHandle = 0;
  const resolvePath = (path: string): string =>
    posix.normalize(path.startsWith("/") ? path : `${homeDirectory}/${path}`);
  const toHandle = (id: number): Buffer => Buffer.from(String(id));
  const fromHandle = (handle: Buffer) => handles.get(Number(handle.toString()));
  const attributes = (node: MemoryNode): Attributes => ({
    mode: (node.kind === "dir" ? 0o040000 : 0o100000) | (node.mode ?? (node.kind === "dir" ? 0o755 : 0o644)),
    uid: 1000,
    gid: 1000,
    size: node.kind === "file" ? node.data.length : 4096,
    atime: 1_700_000_000,
    mtime: 1_700_000_000,
  });
  const longname = (name: string, node: MemoryNode): string => {
    const { size, mode } = attributes(node);
    const rights = [..."rwxrwxrwx"].map((bit, i) => (mode & (0o400 >> i) ? bit : "-")).join("");
    return `${node.kind === "dir" ? "d" : "-"}${rights} 1 deploy deploy ${size} Nov 14 2023 ${name}`;
  };
  const children = (directory: string) =>
    [...files.entries()].filter(([path]) => path !== directory && posix.dirname(path) === directory);

  sftp.on("REALPATH", (reqId, path) => {
    const requested = resolvePath(path);
    const resolved = files.get(requested)?.canonicalPath ?? requested;
    sftp.name(reqId, [{ filename: resolved, longname: resolved, attrs: {} as Attributes }]);
  });
  const stat = (reqId: number, path: string): void => {
    const resolved = resolvePath(path);
    const node = files.get(resolved);
    if (!node || hiddenFromStat.has(resolved)) return void sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
    sftp.attrs(reqId, attributes(node));
  };
  sftp.on("STAT", stat);
  sftp.on("LSTAT", stat);
  sftp.on("OPENDIR", (reqId, path) => {
    const resolved = resolvePath(path);
    if (files.get(resolved)?.kind !== "dir") return void sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
    handles.set(nextHandle, { path: resolved });
    sftp.handle(reqId, toHandle(nextHandle++));
  });
  sftp.on("READDIR", (reqId, handle) => {
    const entry = fromHandle(handle);
    if (!entry || entry.listed) return void sftp.status(reqId, STATUS_CODE.EOF);
    entry.listed = true;
    // OpenSSH also returns these entries for an otherwise empty directory.
    const listing: [string, MemoryNode][] = [[".", { kind: "dir" }], ["..", { kind: "dir" }], ...children(entry.path)];
    sftp.name(
      reqId,
      listing.map(([path, node]) => ({
        filename: posix.basename(path),
        longname: node.longname ?? longname(posix.basename(path), node),
        // SFTP v3 permits empty READDIR attributes; nested listings only include the long name.
        attrs: entry.path === homeDirectory ? attributes(node) : ({} as Attributes),
      })),
    );
  });
  sftp.on("OPEN", (reqId, filename, flags, attrs) => {
    const resolved = resolvePath(filename);
    const node = files.get(resolved);
    if (flags & OPEN_MODE.WRITE) {
      if (flags & OPEN_MODE.EXCL && node) return void sftp.status(reqId, STATUS_CODE.FAILURE);
      if (files.get(posix.dirname(resolved))?.kind !== "dir") return void sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
      if (!node || flags & OPEN_MODE.TRUNC) {
        files.set(resolved, {
          kind: "file",
          data: Buffer.alloc(0),
          mode: node?.mode ?? (node ? 0o644 : (attrs.mode ?? 0o666) & ~0o022),
        });
      }
    } else if (node?.kind !== "file") {
      return void sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
    }
    handles.set(nextHandle, { path: resolved, flags });
    sftp.handle(reqId, toHandle(nextHandle++));
  });
  sftp.on("READ", (reqId, handle, offset, length) => {
    const node = files.get(fromHandle(handle)?.path ?? "");
    if (node?.kind !== "file" || offset >= node.data.length) return void sftp.status(reqId, STATUS_CODE.EOF);
    sftp.data(reqId, node.data.subarray(offset, offset + length));
  });
  sftp.on("WRITE", (reqId, handle, offset, data) => {
    const path = fromHandle(handle)?.path ?? "";
    const node = files.get(path);
    if (node?.kind !== "file") return void sftp.status(reqId, STATUS_CODE.FAILURE);
    const next = Buffer.alloc(Math.max(node.data.length, offset + data.length));
    node.data.copy(next);
    data.copy(next, offset);
    files.set(path, { ...node, data: next });
    sftp.status(reqId, STATUS_CODE.OK);
  });
  sftp.on("FSETSTAT", (reqId, handle, attrs) => {
    const node = files.get(fromHandle(handle)?.path ?? "");
    if (!node) return void sftp.status(reqId, STATUS_CODE.FAILURE);
    if (attrs.mode !== undefined) {
      chmodRequests.push(attrs.mode & 0o7777);
      node.mode = attrs.mode & 0o7777;
    }
    sftp.status(reqId, STATUS_CODE.OK);
  });
  sftp.on("FSTAT", (reqId, handle) => {
    const node = files.get(fromHandle(handle)?.path ?? "");
    if (!node) return void sftp.status(reqId, STATUS_CODE.FAILURE);
    sftp.attrs(reqId, attributes(node));
  });
  sftp.on("CLOSE", (reqId, handle) => {
    const entry = fromHandle(handle);
    handles.delete(Number(handle.toString()));
    if (entry?.flags && entry.flags & OPEN_MODE.WRITE && entry.path.endsWith("/close-fails.txt")) {
      return void sftp.status(reqId, STATUS_CODE.FAILURE);
    }
    sftp.status(reqId, STATUS_CODE.OK);
  });
  sftp.on("MKDIR", (reqId, path) => {
    const resolved = resolvePath(path);
    if (files.has(resolved) || files.get(posix.dirname(resolved))?.kind !== "dir") {
      return void sftp.status(reqId, STATUS_CODE.FAILURE);
    }
    files.set(resolved, { kind: "dir" });
    sftp.status(reqId, STATUS_CODE.OK);
  });
  sftp.on("RMDIR", (reqId, path) => {
    const resolved = resolvePath(path);
    if (files.get(resolved)?.kind !== "dir") return void sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
    if (children(resolved).length > 0) return void sftp.status(reqId, STATUS_CODE.FAILURE);
    files.delete(resolved);
    sftp.status(reqId, STATUS_CODE.OK);
  });
  sftp.on("REMOVE", (reqId, path) => {
    const resolved = resolvePath(path);
    if (files.get(resolved)?.kind !== "file") return void sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
    files.delete(resolved);
    sftp.status(reqId, STATUS_CODE.OK);
  });
  sftp.on("RENAME", (reqId, oldPath, newPath) => {
    const from = resolvePath(oldPath);
    const to = resolvePath(newPath);
    if (!files.has(from)) return void sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
    if (files.has(to)) return void sftp.status(reqId, STATUS_CODE.FAILURE);
    for (const [path, node] of [...files.entries()]) {
      if (path === from || path.startsWith(`${from}/`)) {
        files.delete(path);
        files.set(`${to}${path.slice(from.length)}`, node);
      }
    }
    sftp.status(reqId, STATUS_CODE.OK);
  });
}
