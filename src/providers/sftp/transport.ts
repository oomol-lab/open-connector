import type { Socket } from "node:net";

export interface SftpCredential {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  /** SHA256 host key fingerprint the user pinned, without the `SHA256:` prefix. */
  hostKeyFingerprint?: string;
}

export interface SftpConnectOptions {
  /** Always the socket already pinned by the shared egress guard. */
  socket: Socket;
  credential: SftpCredential;
  handshakeTimeoutMs: number;
  verifyHostKey(key: Uint8Array): boolean;
  onError(error: Error & { level?: string }): void;
}

interface SftpEntry {
  name: string;
  type: string;
  size: number;
  modifyTime?: number;
  permissions: string;
}

interface SftpStats {
  isDirectory: boolean;
  isFile: boolean;
  isSymbolicLink: boolean;
  size: number;
  mode: number;
  modifyTime?: number;
  accessTime?: number;
  uid: number;
  gid: number;
}

/** Opening exclusively and finishing the transfer (including CLOSE) can fail independently. */
export type SftpUpload = (body: AsyncIterable<Uint8Array>, signal: AbortSignal) => Promise<void>;

export interface SftpTransport {
  cwd(): Promise<string>;
  list(path: string): Promise<SftpEntry[]>;
  stat(path: string): Promise<SftpStats>;
  exists(path: string): Promise<string | false>;
  read(path: string): Promise<ReadableStream<Uint8Array>>;
  openUpload(path: string, overwrite: boolean): Promise<SftpUpload>;
  delete(path: string): Promise<unknown>;
  mkdir(path: string, recursive: boolean): Promise<unknown>;
  rename(from: string, to: string): Promise<unknown>;
  rmdir(path: string, recursive: boolean): Promise<unknown>;
  end(): Promise<unknown>;
}
