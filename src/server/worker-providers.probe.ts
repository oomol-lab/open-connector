import type { CatalogIndex } from "../catalog-index.ts";
import type { ImapFlowOptions } from "imapflow";
import type { AddressInfo, Server } from "node:net";

import { ImapFlow } from "imapflow";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readProviderAllowlist } from "../../scripts/provider-allowlist.ts";
import { createMailProtocol } from "../mail/imap-smtp/protocol.ts";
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
} from "../providers/sftp/test-server.ts";
import { checkMailManagement } from "./worker-probe/mail-management.ts";
import { createMailServers } from "./worker-probe/mail-servers.ts";
import { startWorkerProbe } from "./worker-probe/workerd.ts";

async function listen(listener: Server): Promise<number> {
  if (!listener.listening) {
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
  }
  return (listener.address() as AddressInfo).port;
}

describe("provider transports in workerd", () => {
  let directory: string;
  let worker: Awaited<ReturnType<typeof startWorkerProbe>>;
  let mail: ReturnType<typeof createMailServers>;
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "open-connector-workerd-"));
    mail = createMailServers(directory);
    worker = await startWorkerProbe(directory);
  }, 20000);

  afterAll(async () => {
    await worker?.stop();
    for (const listener of [server, mail?.imap, mail?.implicit, mail?.upgrade, mail?.refused]) {
      if (listener?.listening) listener.close();
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("loads every selected executor module and matches its callable actions to the catalog", async () => {
    const { providers } = JSON.parse(await readFile("catalog/apps-index.json", "utf8")) as CatalogIndex;
    const selected = readProviderAllowlist();
    const expected: Record<string, string[]> = {};
    for (const { provider } of providers) {
      if (selected && !selected.includes(provider.service)) continue;
      expected[provider.service] = provider.actions.map(({ id }) => id).sort();
    }
    await worker.run("registry", expected);
  }, 25000);

  it("negotiates mail TLS, checks hostnames and sends only after STARTTLS", async () => {
    mail.reset();
    await worker.run("mail", {
      imap: await listen(mail.imap),
      implicit: await listen(mail.implicit),
      upgrade: await listen(mail.upgrade),
      refused: await listen(mail.refused),
    });
    expect(mail.commands.filter((cmd) => cmd === "clear:STARTTLS")).toHaveLength(3);
    expect(mail.commands).not.toContain("clear:AUTH");
    expect(mail.commands.filter((cmd) => cmd === "AUTH")).toHaveLength(3);
    expect(mail.commands.filter((cmd) => cmd === "LOGIN")).toHaveLength(1);
    expect(mail.messages[0]).toContain("Subject: worker probe");
  }, 25000);

  it.each(["node", "workerd"])(
    "exercises mailbox management and draft delivery over TLS in %s",
    async (runtime) => {
      mail.reset();
      const imap = await listen(mail.imap);
      const implicit = await listen(mail.implicit);
      if (runtime === "workerd") {
        await worker.run("mail-management", { imap, implicit });
      } else {
        const tls = { ca: await readFile(join(directory, "mail.pem")), servername: "mail.example.test" };
        const protocol = createMailProtocol(
          { displayName: "mail", attachmentFallbackPrefix: "probe" },
          {
            createImapClient: (options) =>
              new ImapFlow({ ...options, host: "127.0.0.1", port: imap, tls } as ImapFlowOptions),
            createSmtpTransport: (options) =>
              nodemailer.createTransport({ ...options, host: "127.0.0.1", port: implicit, secure: true, tls }),
          },
        );
        await checkMailManagement(protocol, {
          email: "test@example.com",
          authorizationCode: "test",
          imapHost: tls.servername,
          smtpHost: tls.servername,
        });
      }
      expect(mail.commands).toContain("UID FETCH 2,1");
      expect(mail.commands.filter((command) => /^UID STORE 1[,:]2$/.test(command))).toHaveLength(1);
      expect(mail.commands).toContain("UID EXPUNGE 7");
      expect(mail.commands).not.toContain("EXPUNGE");
      expect(mail.commands).not.toContain("CLOSE");
      expect(mail.commands.filter((command) => command === "AUTH")).toHaveLength(1);
      expect(mail.messages).toHaveLength(1);
      expect(mail.messages[0]).toContain("Subject: draft probe");
      expect(mail.messages[0]).not.toMatch(/Bcc:|blind@example.com/i);
    },
    25000,
  );

  it("streams IMAP attachments from request-local storage into transit", async () => worker.run("attachment"), 25000);

  it("pins SSH keys and preserves exclusive OPEN, permissions, CLOSE and abort behavior", async () => {
    resetFiles();
    const raced = homeDirectory + "/race.txt";
    files.set(raced, { kind: "file", data: Buffer.from("first") });
    hiddenFromStat.add(raced);
    // Some servers supply a numeric mode but no Unix permissions in the long name.
    files.set(homeDirectory + "/sticky", { kind: "dir", mode: 0o1777, longname: "sticky" });
    files.set(homeDirectory + "/setids", { kind: "file", mode: 0o6755, longname: "setids", data: Buffer.alloc(0) });
    files.set(homeDirectory + "/noexec", { kind: "file", mode: 0o7666, longname: "noexec", data: Buffer.alloc(0) });
    // This peer interprets the backslash in one directory as a path separator.
    const ambiguous = homeDirectory + "/ambiguous";
    files.set(ambiguous, { kind: "dir" });
    files.set(ambiguous + "/keep.txt", { kind: "file", data: Buffer.alloc(0) });
    files.set(ambiguous + "/tree\\leaf", {
      kind: "file",
      data: Buffer.alloc(0),
      canonicalPath: ambiguous + "/tree/leaf",
    });
    await worker.run("sftp", {
      port: await listen(server),
      privateKey: userKey.private,
      passphrase: privateKeyPassphrase,
      fingerprint: hostKeyFingerprint,
    });
    expect(files.get(raced)).toEqual({ kind: "file", data: Buffer.from("first") });
    expect(files.has(ambiguous + "/keep.txt")).toBe(true);
    expect(files.has(ambiguous + "/tree\\leaf")).toBe(true);
    expect(files.get(homeDirectory + "/notes.txt")?.mode).toBe(0o644);
    expect(chmodRequests).toEqual([]);
  }, 25000);

  it("signs single and multipart video uploads", async () => worker.run("bilibili"), 25000);
  it("validates credentials and signs all OSS actions without browser globals", async () => worker.run("oss"), 25000);
  it("round-trips Weixin media including aligned and empty files", async () => worker.run("weixin"), 25000);
});
