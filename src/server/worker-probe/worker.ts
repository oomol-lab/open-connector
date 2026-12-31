import type { TransitFileStore } from "../../core/types.ts";
import type { TcpNetConnectOpts } from "node:net";

import assert from "node:assert/strict";
import { connect } from "node:net";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { createPinnedLookup } from "../../core/guarded-socket.ts";
import { createMailProtocol } from "../../mail/imap-smtp/protocol.ts";
import { executeMailAction } from "../../mail/imap-smtp/runtime.ts";
import { neteaseMailRuntimeConfig } from "../../providers/netease_mail/config.ts";
import { executorModules } from "../../providers/registry.cloudflare.generated.ts";
import { createSftpContext, sftpActionHandlers, validateSftpCredential } from "../../providers/sftp/runtime.ts";
import { checkMailManagement } from "./mail-management.ts";
import { checkBilibili, checkWeixin } from "./media.ts";
import { checkAliyunOss } from "./oss.ts";

const lookup = async () => [{ address: "93.184.216.34", family: 4 as const }];

async function checkRegistry(expected: Record<string, string[]>): Promise<void> {
  assert.deepEqual(Object.keys(executorModules).sort(), Object.keys(expected).sort());
  for (const [service, load] of Object.entries(executorModules)) {
    const { executors } = await load().catch((cause: unknown) => {
      throw new Error(`Could not load ${service}: ${String(cause)}`);
    });
    assert.deepEqual(Object.keys(executors).sort(), expected[service], service);
    for (const [id, execute] of Object.entries(executors)) assert.equal(typeof execute, "function", id);
  }
}

// Exercise the production DNS guard before substituting the loopback test peer.
// The stand-alone workerd config also denies any non-loopback socket.
function testSocket(options: TcpNetConnectOpts, port: number) {
  assert.ok(options.lookup);
  return connect({ ...options, port, lookup: createPinnedLookup([{ address: "127.0.0.1", family: 4 }]) });
}

interface MailPorts {
  imap: number;
  implicit: number;
  upgrade: number;
  refused: number;
}

async function checkMail(ports: MailPorts, management = false): Promise<void> {
  const config = { displayName: "mail", attachmentFallbackPrefix: "probe" };
  const mail = createMailProtocol(
    { ...config, enforceHostNetworkPolicy: true },
    {
      lookup,
      connectSocket: (options) => testSocket(options, options.port === 993 ? ports.imap : options.port),
    },
  );
  const credential = {
    email: "test@example.com",
    authorizationCode: "test",
    imapHost: "mail.example.test",
    smtpHost: "mail.example.test",
    smtpPort: ports.implicit,
    smtpSecure: true,
  };
  if (management) return await checkMailManagement(mail, credential);
  assert.equal((await mail.listFolders(credential))[0]?.path, "INBOX");
  await mail.validateSmtpCredential(credential);
  const result = await mail.sendMail(
    { ...credential, smtpPort: ports.upgrade, smtpSecure: false },
    { to: ["to@example.com"], text: "Hello", subject: "worker probe" },
  );
  assert.deepEqual(result.accepted, ["to@example.com"]);
  // A built-in mailbox uses its fixed hostname instead of the user-configured host path.
  await createMailProtocol(config).validateSmtpCredential({ ...credential, smtpHost: "localhost" });
  // Even a peer that advertises AUTH must not get credentials if it refuses TLS.
  await assert.rejects(mail.validateSmtpCredential({ ...credential, smtpPort: ports.refused, smtpSecure: false }));
  await assert.rejects(mail.validateImapCredential({ ...credential, imapHost: "wrong.example.test" }));
  await assert.rejects(mail.validateSmtpCredential({ ...credential, smtpHost: "wrong.example.test" }));
  await assert.rejects(
    mail.validateSmtpCredential({
      ...credential,
      smtpHost: "wrong.example.test",
      smtpPort: ports.upgrade,
      smtpSecure: false,
    }),
  );
}

async function checkAttachment(): Promise<void> {
  const size = 256 * 1024 + 17;
  const bytes = new Uint8Array(size).fill(73);
  const config = neteaseMailRuntimeConfig;
  const protocol = createMailProtocol(config, {
    createImapClient: () => ({
      async connect() {},
      async logout() {},
      async list() {
        return [];
      },
      async mailboxOpen() {},
      async download() {
        return {
          meta: { expectedSize: size, filename: "附件.bin", contentType: "application/octet-stream" },
          content: (async function* () {
            yield bytes.subarray(0, 65536);
            yield bytes.subarray(65536);
          })(),
        };
      },
    }),
  });
  const result = (await executeMailAction(
    "download_attachment",
    { uid: 1, attachmentId: "2" },
    {
      config,
      protocol,
      values: { email: "probe@163.com", authorizationCode: "abcdefghijklmnop" },
      fetcher: fetch,
      transitFiles: {
        maxBytes: size,
        async create() {
          throw new Error("Unexpected buffered attachment");
        },
        async read() {
          throw new Error("Unexpected attachment read");
        },
        async delete() {
          return false;
        },
        async createFromStream({ body, name, mimeType }) {
          assert.deepEqual(new Uint8Array(await new Response(body).arrayBuffer()), bytes);
          assert.equal(name, "附件.bin");
          return { fileId: "out", downloadUrl: "https://example.test/out", name, mimeType, sizeBytes: size };
        },
      },
    },
  )) as { file: { sizeBytes: number } };
  assert.equal(result.file.sizeBytes, size);
}

interface SftpFixture {
  port: number;
  privateKey: string;
  passphrase: string;
  fingerprint: string;
}

async function checkSftp({ port, privateKey, passphrase, fingerprint }: SftpFixture): Promise<void> {
  const deps = { lookup, connectSocket: (options: TcpNetConnectOpts) => testSocket(options, port) };
  const account = { host: "sftp.example.com", username: "deploy" };
  const values = { ...account, password: "correct-password" };
  const { metadata } = await validateSftpCredential(values, undefined, deps);
  assert.equal(metadata?.hostKeyFingerprint, fingerprint);
  await validateSftpCredential({ ...account, privateKey, passphrase }, undefined, deps);
  // A valid PEM envelope can still contain an incomplete key.
  const invalidKey = {
    ...account,
    privateKey: "-----BEGIN RSA PRIVATE KEY-----\nMIIEvgIBAA==\n-----END RSA PRIVATE KEY-----",
  };
  await assert.rejects(validateSftpCredential(invalidKey, undefined, deps), { status: 400 });
  const invalid = createSftpContext(invalidKey, metadata!, undefined, undefined, deps);
  await assert.rejects(sftpActionHandlers.stat({ path: "." }, invalid), { status: 401 });
  await assert.rejects(
    validateSftpCredential({ ...account, privateKey, passphrase }, undefined, {
      lookup,
      connectSocket() {
        throw new Error("Connection refused");
      },
    }),
    { status: 502 },
  );
  await assert.rejects(validateSftpCredential({ ...values, password: "wrong" }, undefined, deps), { status: 400 });
  await assert.rejects(validateSftpCredential({ ...values, host: "127.0.0.1" }, undefined, deps), { status: 400 });
  const changed = createSftpContext(values, { hostKeyFingerprint: "A".repeat(43) }, undefined, undefined, deps);
  await assert.rejects(sftpActionHandlers.stat({ path: "." }, changed), { status: 401 });

  const bytes = new Uint8Array(128 * 1024 + 17).fill(97);
  const store: TransitFileStore = {
    maxBytes: bytes.length,
    async create() {
      throw new Error("Expected streaming download");
    },
    async read() {
      throw new Error("Expected streaming upload");
    },
    async delete() {
      return false;
    },
    async response() {
      return new Response(bytes, { headers: { "content-length": String(bytes.length) } });
    },
    async createFromStream({ body, name, mimeType }) {
      assert.deepEqual(new Uint8Array(await new Response(body).arrayBuffer()), bytes);
      return { fileId: "out", downloadUrl: "https://example.test/out", name, mimeType, sizeBytes: bytes.length };
    },
  };
  const ctx = createSftpContext(values, metadata!, store, undefined, deps);
  const actions = sftpActionHandlers;
  const home = (await actions.list_directory({ path: "." }, ctx)) as {
    entries: { name: string; permissions: string }[];
  };
  const modes = new Map(home.entries.map(({ name, permissions }) => [name, permissions]));
  assert.equal(modes.get("sticky"), "rwxrwxrwt");
  assert.equal(modes.get("setids"), "rwsr-sr-x");
  assert.equal(modes.get("noexec"), "rwSrwSrwT");
  const upload = (path: string, overwrite = false) =>
    actions.upload_file({ path, file: { fileId: "in" }, overwrite }, ctx);
  await actions.create_directory({ path: "one/two", recursive: true }, ctx);
  await upload("one/two/file.txt");
  const stats = (await actions.stat({ path: "one/two/file.txt" }, ctx)) as { mode: string };
  assert.equal(stats.mode, "0600");
  assert.deepEqual(await actions.download_file({ path: "one/two/file.txt" }, ctx), {
    path: "one/two/file.txt",
    file: {
      fileId: "out",
      downloadUrl: "https://example.test/out",
      name: "file.txt",
      mimeType: "application/octet-stream",
      sizeBytes: bytes.length,
    },
  });
  await actions.rename({ fromPath: "one/two/file.txt", toPath: "one/new.txt" }, ctx);
  const listing = (await actions.list_directory({ path: "one" }, ctx)) as {
    entries: { name: string; type: string; permissions: string }[];
  };
  assert.deepEqual(
    listing.entries.map(({ name, type, permissions }) => [name, type, permissions]),
    [
      ["new.txt", "file", "rw-------"],
      ["two", "directory", "rwxr-xr-x"],
    ],
  );
  await upload("notes.txt", true);
  await assert.rejects(upload("notes.txt"), { status: 400 });
  await assert.rejects(upload("race.txt"), /created exclusively/);
  await assert.rejects(upload("close-fails.txt"), /server refused/);
  await actions.delete_file({ path: "one/new.txt" }, ctx);
  await upload("one/two/a\\b.txt");
  await actions.remove_directory({ path: "one", recursive: true }, ctx);
  await assert.rejects(actions.stat({ path: "one" }, ctx), { status: 404 });
  await assert.rejects(actions.remove_directory({ path: "ambiguous", recursive: true }, ctx), { status: 502 });
  const abort = new AbortController();
  let cancelled = false;
  store.response = async () =>
    new Response(
      new ReadableStream(
        {
          pull() {
            queueMicrotask(() => abort.abort());
          },
          cancel() {
            cancelled = true;
          },
        },
        // Abort only after the upload has opened the file and requested its first bytes.
        { highWaterMark: 0 },
      ),
      { headers: { "content-length": "1" } },
    );
  const stalled = createSftpContext(values, metadata!, store, abort.signal, deps);
  await assert.rejects(actions.upload_file({ path: "pending", file: { fileId: "in" } }, stalled), { status: 504 });
  assert.ok(cancelled);
}

export default {
  async fetch(request: Request): Promise<Response> {
    setDefaultGuardedFetchDnsLookup(lookup);
    try {
      switch (new URL(request.url).pathname) {
        case "/registry":
          await checkRegistry((await request.json()) as Record<string, string[]>);
          break;
        case "/mail-management":
          await checkMail((await request.json()) as MailPorts, true);
          break;
        case "/mail":
          await checkMail((await request.json()) as MailPorts);
          break;
        case "/attachment":
          await checkAttachment();
          break;
        case "/sftp":
          await checkSftp((await request.json()) as SftpFixture);
          break;
        case "/bilibili":
          await checkBilibili();
          break;
        case "/oss":
          await checkAliyunOss();
          break;
        case "/weixin":
          await checkWeixin();
          break;
        default:
          return new Response(null, { status: 404 });
      }
      return new Response("ok");
    } catch (error) {
      return new Response(error instanceof Error ? error.stack : String(error), { status: 500 });
    }
  },
};
