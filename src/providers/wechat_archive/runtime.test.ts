import type { ArchiveContext } from "./runtime.ts";
import type { Schema } from "@cfworker/json-schema";

import { Validator } from "@cfworker/json-schema";
import { createHash } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { mkdtemp, mkdir, copyFile, readdir, readFile, writeFile, rm, symlink, utimes, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { optionalRecord, requiredRecord } from "../../core/cast.ts";
import { validateActionInput } from "../../core/validation.ts";
import { wechatArchiveActions } from "./actions.ts";
import { captureJson, fileFingerprint, parseExport, readArchiveFile, WechatArchive } from "./archive.ts";
import { WechatImages } from "./images.ts";
import { withArchiveAttachment } from "./incremental.ts";
import { wechatArchiveHandlers } from "./runtime.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open) };
});

const batch = `${"b".repeat(64)}.jsonl`;
const mediaId = "922ae840a5b5f1c7991a44d0fcf10f6d4f3df4d3599985bc2306cc35517de604";
let root: string;
let context: ArchiveContext;
let downloaded: File | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(realpathSync(tmpdir()), "wechat-archive-test-"));
  await mkdir(join(root, "attachments"));
  const fixtures = new URL("./fixtures/", import.meta.url);
  for (const name of await readdir(fixtures))
    await copyFile(new URL(name, fixtures), join(root, name.endsWith(".jsonl") ? "" : "attachments", name));
  downloaded = undefined;
  context = {
    archive: new WechatArchive(root),
    transitFiles: {
      maxBytes: 1024,
      async create(file) {
        downloaded = file;
        return {
          fileId: "fixture",
          downloadUrl: "/test-file",
          sizeBytes: file.size,
          name: file.name,
          mimeType: file.type,
        };
      },
      async createFromStream(stream) {
        const blob = await new Response(stream.body).blob();
        return this.create(new File([blob], stream.name, { type: stream.mimeType }));
      },
      async read() {
        throw new Error("not used");
      },
      async delete() {
        throw new Error("not used");
      },
    },
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("publishes only converted PNG bytes with matching metadata, and never falls back to WXGF", async () => {
  const source = Buffer.from("wxgf synthetic source");
  const sourceHash = createHash("sha256").update(source).digest("hex");
  const manifestPath = join(root, "attachments", `${mediaId}.json`);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.stored = { ...manifest.stored, format: "wxgf", sha256: sourceHash, size: source.length };
  await writeFile(manifestPath, JSON.stringify(manifest));
  await writeFile(join(root, "attachments", `${sourceHash}.wxgf`), source);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const hash = createHash("sha256").update(png).digest("hex");
  context.images = new WechatImages({ root: join(root, "converted") });
  const convert = vi.spyOn(context.images, "convert").mockResolvedValue({
    path: join(root, "converted-example.png"),
    width: 1,
    height: 1,
    size_bytes: png.length,
    sha256: hash,
    source_sha256: sourceHash,
  });
  await writeFile(join(root, "converted-example.png"), png);
  const before = await readFile(manifestPath);
  const result = await call("download_attachment", { attachment_id: mediaId });
  expect(result.file).toMatchObject({ mimeType: "image/png", name: `${hash}.png`, sizeBytes: png.length });
  expect(result.attachment).toMatchObject({
    format: "png",
    sha256: hash,
    archive_path: null,
    source_sha256: sourceHash,
    representation: "converted_image",
  });
  expect(Buffer.from(await downloaded!.arrayBuffer())).toEqual(png);
  expect(await readFile(manifestPath)).toEqual(before);
  expect(await readFile(join(root, "attachments", `${sourceHash}.wxgf`))).toEqual(source);

  downloaded = undefined;
  convert.mockRejectedValue(new Error("Unsupported WXGF"));
  await expect(call("download_attachment", { attachment_id: mediaId })).rejects.toThrow("Unsupported WXGF");
  expect(downloaded).toBeUndefined();

  convert.mockClear();
  await writeFile(join(root, "attachments", `${sourceHash}.wxgf`), Buffer.alloc(source.length));
  await expect(call("download_attachment", { attachment_id: mediaId })).rejects.toThrow("exported hash");
  expect(convert).not.toHaveBeenCalled();
});

async function call(name: string, input: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const definition = wechatArchiveActions.find((action) => action.name === name)!;
  expect(validateActionInput(definition, input)).toMatchObject({ valid: true });
  const result = await wechatArchiveHandlers[name]!(input, context);
  const validation = new Validator(definition.outputSchema as Schema, "2020-12", false).validate(result);
  expect(validation.errors).toEqual([]);
  return requiredRecord(result, "output");
}

async function addBatch(rows: unknown[], id: string, identity = "a".repeat(64)): Promise<void> {
  const cursor = Buffer.from(JSON.stringify({ v: 1, table: "Msg_test", database: identity, last_id: 100 })).toString(
    "base64url",
  );
  const record = {
    type: "batch",
    batch_id: id.repeat(64),
    data: { db: "message/message_0.db", table: "Msg_test", messages: rows, cursor, warnings: [] },
  };
  const path = join(root, `${id.repeat(64)}.jsonl`);
  await writeFile(path, `${captureJson(record)}\n`);
  const later = new Date(Date.now() + 5000);
  await utimes(path, later, later);
}

describe("wechat_archive", () => {
  it("keeps media keys in the source archive while excluding them from reads, snippets and transit exports", async () => {
    const original = (await context.archive.snapshot()).rows.find((row) => row.mediaId === mediaId)!;
    const source = {
      ...original.raw,
      content_summary: "Media report",
      message_content: "<msg><appmsg><appattach><aeskey>fixture-xml-secret</aeskey></appattach></appmsg></msg>",
      message_content_parsed: {
        title: "production.pdf",
        aeskey: "fixture-image-secret",
        refermsg: {
          displayname: "Supplier",
          svrid: "9223372036854775806",
          content_raw: '<msg><img aeskey="fixture-quote-secret" /></msg>',
          content_parsed: { title: "Shipment approved", aeskey: "fixture-nested-secret", width: 640 },
        },
        forward_items: [
          {
            datatitle: "Shipping label",
            cdnthumbkey: "fixture-thumb-secret",
            nested_items: [{ cdndatakey: "fixture-data-secret", text: "Delivery Tuesday" }],
          },
        ],
      },
    };
    await addBatch([source], "c");
    const row = (await context.archive.snapshot()).rows.find((item) => item.messageId === original.messageId)!;
    const manifest = JSON.parse(await readFile(join(root, "attachments", `${mediaId}.json`), "utf8"));
    manifest.data.aeskey = "fixture-manifest-secret";
    const manifestPath = join(root, "attachments", `${row.mediaId}.json`);
    await writeFile(manifestPath, JSON.stringify(manifest));
    const batchPath = join(root, `${"c".repeat(64)}.jsonl`);
    const sourceBytes = await readFile(batchPath);
    const manifestBytes = await readFile(manifestPath);

    const timeline = await call("read_timeline", { chat: "factory@chatroom", type: "file" });
    const rawTimeline = await call("read_timeline", { chat: "factory@chatroom", type: "file", include_raw: true });
    const message = await call("get_message", { message_id: row.messageId });
    const around = await call("read_message_context", { message_id: row.messageId, include_raw: true });
    const search = await call("search_messages", { keyword: "Shipment", include_raw: true });
    expect(search.messages[0].match).toContain("Shipment approved");
    expect((await call("search_messages", { keyword: "fixture-image-secret" })).messages).toEqual([]);
    expect((await call("search_messages", { keyword: "fixture-quote-secret" })).messages).toEqual([]);

    await call("export_inventory");
    const entry = JSON.parse(await downloaded!.text()).files.find(
      (file: any) => file.path === `${"c".repeat(64)}.jsonl`,
    );
    await call("export_batch", { path: entry.path, fingerprint: entry.fingerprint });
    const exported = JSON.parse(await downloaded!.text());
    expect(exported.status).toBe("ok");
    expect(exported.messages[0].message.raw.server_id).toBe("9223372036854775805");
    for (const output of [timeline, rawTimeline, message, around, search, exported]) {
      expect(JSON.stringify(output)).not.toMatch(/fixture-[a-z]+-secret/);
      expect(JSON.stringify(output)).not.toMatch(/"(?:aeskey|cdnthumbkey|cdndatakey)"/);
    }
    expect(message.message).toMatchObject({
      id: { message_id: row.messageId },
      text: "Media report",
      content: { title: "production.pdf", refermsg: { content_parsed: { title: "Shipment approved", width: 640 } } },
      attachment: { attachment_id: row.mediaId, available: true },
      raw: { message_content: "[Media credentials omitted]" },
    });
    await call("download_attachment", { attachment_id: row.mediaId });
    expect(await downloaded!.text()).toBe("%PDF-1.4\nSynthetic archive fixture\n");
    expect((await context.archive.snapshot()).rows.find((item) => item.messageId === row.messageId)!.raw).toEqual(
      source,
    );
    expect(await readFile(batchPath)).toEqual(sourceBytes);
    expect(await readFile(manifestPath)).toEqual(manifestBytes);
  });

  it("follows native sort sequences without losing 64-bit precision", async () => {
    await addBatch(
      [
        {
          local_id: 20,
          server_id_str: "20",
          talker: "sequence@chatroom",
          kind_name: "text",
          sort_seq: 9223372036854775806n,
          create_time: 10,
        },
        {
          local_id: 21,
          server_id_str: "21",
          talker: "sequence@chatroom",
          kind_name: "text",
          sort_seq: 9223372036854775805n,
          create_time: 30,
        },
        {
          local_id: 19,
          server_id_str: "19",
          talker: "sequence@chatroom",
          kind_name: "text",
          sort_seq: 9223372036854775806n,
          create_time: 20,
        },
      ],
      "c",
    );
    const result = await call("read_timeline", { chat: "sequence@chatroom", order: "asc" });
    expect(result.messages.map((row: any) => row.id.local_id)).toEqual([21, 19, 20]);
  });

  it("recognizes attachment bytes that arrive after the manifest and preserves the original filename", async () => {
    const manifestPath = join(root, "attachments", `${mediaId}.json`);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const payloadPath = join(root, "attachments", basenameFromStored(manifest));
    const payload = await readFile(payloadPath);
    await rm(payloadPath);
    const pending = await call("read_timeline", { chat: "factory@chatroom", type: "file" });
    expect(pending.messages[0].attachment).toMatchObject({ status: "resolved", available: false });
    await writeFile(payloadPath, payload);
    manifest.stored.path = "/etc/hosts";
    await writeFile(manifestPath, JSON.stringify(manifest));
    const result = await call("download_attachment", { attachment_id: mediaId });
    expect(result.file.name).toBe("production.pdf");
    expect(await downloaded!.text()).toBe(payload.toString());
  });

  it("reports the exported capture result without turning incomplete capture into complete coverage", async () => {
    await writeFile(
      join(root, "run-abc123.json"),
      JSON.stringify({
        type: "result",
        complete: false,
        message_coverage_complete: true,
        attachment_completeness: "not_established",
        media: { pending: 9 },
      }),
    );
    const result = await call("get_status");
    expect(result.status.last_capture_result).toMatchObject({
      complete: false,
      attachment_completeness: "not_established",
      media: { pending: 9 },
    });
  });

  it("reads the Python-produced format, preserving 64-bit IDs, whitespace, and unknown fields", async () => {
    const result = await call("read_timeline", { chat: "factory@chatroom", order: "asc", include_raw: true });
    expect(result.messages).toHaveLength(4);
    const first = result.messages[0];
    expect(first.raw.server_id).toBe("9223372036854775806");
    expect(first.id.server_id_str).toBe("9223372036854775806");
    expect(first.text).toBe("  Ship 12 units by Friday.\n保留换行  ");
    expect(first.is_from_me).toBeNull();
    expect(first.time_iso).toBe("2023-11-14T22:13:20.000Z");
    expect(result.freshness.live).toBe(false);
    const status = await call("get_status");
    expect(status.status).toMatchObject({ readiness: "ready", messages: 4, batches: 1 });
    const sessions = await call("list_sessions");
    expect(sessions.sessions[0]).toMatchObject({ username: "factory@chatroom", unread_count: null, message_count: 4 });
    expect((await call("resolve_chat", { query: "factory" })).candidates).toHaveLength(1);
  });

  it("searches nested quotes and forwarded content, and reads context with stable IDs", async () => {
    const result = await call("search_messages", { keyword: "Tuesday" });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content.forward_items[0].text).toContain("Tuesday");
    const quote = await call("search_messages", { keyword: "12 units", type: "quote" });
    expect(quote.messages[0].text).toBe("Confirmed");
    expect(quote.messages[0].content.refermsg.svrid).toBe("9223372036854775806");
    const around = await call("read_message_context", {
      message_id: quote.messages[0].id.message_id,
      before_count: 1,
      after_count: 1,
    });
    expect(around.messages.map((row: any) => row.context_role)).toEqual(["before", "anchor", "after"]);
    const full = await call("get_message", { message_id: quote.messages[0].id.message_id });
    expect(full.message.raw.message_content_parsed.title).toBe("Confirmed");
  });

  it("binds media using Python's exact revision hash, relocates bytes, and downloads originals", async () => {
    const result = await call("read_timeline", { chat: "factory@chatroom", type: "file" });
    expect(result.messages[0].attachment).toMatchObject({ attachment_id: mediaId, available: true, format: "pdf" });
    const download = await call("download_attachment", { attachment_id: mediaId });
    expect(download.file.mimeType).toBe("application/pdf");
    expect(await downloaded!.text()).toBe("%PDF-1.4\nSynthetic archive fixture\n");
  });

  it("notices new batches and updated media without a restart, deduplicates rescans, and rejects old revision media", async () => {
    const first = await call("read_timeline", { chat: "factory@chatroom", type: "file", include_raw: true });
    const original = requiredRecord(parseExport(await readFile(join(root, batch), "utf8")), "batch");
    const page = requiredRecord(original.data, "page");
    await addBatch(page.messages as unknown[], "c");
    expect((await call("get_status")).status.messages).toBe(4);
    const changed = { ...first.messages[0].raw, content_summary: "Updated specification" };
    await addBatch([changed], "d");
    const revised = await call("read_timeline", { chat: "factory@chatroom", type: "file" });
    expect(revised.messages[0].id.message_id).toBe(first.messages[0].id.message_id);
    expect(revised.messages[0].attachment).toMatchObject({ available: false, status: "not_exported" });
    await expect(call("download_attachment", { attachment_id: mediaId })).rejects.toThrow(
      "current archived message revision",
    );
    const id = revised.messages[0].attachment.attachment_id;
    const media = JSON.parse(await readFile(join(root, "attachments", `${mediaId}.json`), "utf8"));
    await writeFile(
      join(root, "attachments", `${id}.json`),
      JSON.stringify({ ...media, status: "local_bytes_missing", stored: null }),
    );
    expect(
      (await call("read_timeline", { chat: "factory@chatroom", type: "file" })).messages[0].attachment.status,
    ).toBe("local_bytes_missing");
  });

  it("does not conflate local IDs or zero server IDs across databases", async () => {
    await addBatch(
      [
        {
          local_id: 1,
          server_id_str: "0",
          talker: "factory@chatroom",
          kind_name: "text",
          content_summary: "Different database",
          create_time: 1700000004,
        },
      ],
      "c",
      "d".repeat(64),
    );
    const result = await call("read_timeline", { chat: "factory@chatroom" });
    expect(result.messages).toHaveLength(5);
    expect(new Set(result.messages.map((row: any) => row.id.message_id)).size).toBe(5);
    await expect(call("read_message_context", { chat: "factory@chatroom", local_id: 1 })).rejects.toThrow(
      "multiple databases",
    );
  });

  it("keeps unresolved talkers addressable without inventing identities", async () => {
    await addBatch([{ local_id: 10, server_id_str: "0", kind_name: "unknown" }], "c");
    const sessions = await call("list_sessions", { type_filter: "unknown" });
    expect(sessions.sessions).toHaveLength(1);
    expect(sessions.sessions[0].username).toMatch(/^unresolved:/);
    expect((await call("read_timeline", { chat: sessions.sessions[0].username })).messages).toHaveLength(1);
  });

  it("handles pagination, explicit time zones, sender/type filters, and unknown self identity", async () => {
    const first = await call("read_timeline", { chat: "factory@chatroom", limit: 2 });
    const second = await call("read_timeline", { chat: "factory@chatroom", limit: 2, offset: 2 });
    expect(first.query.has_more).toBe(true);
    expect(second.query.has_more).toBe(false);
    expect(new Set([...first.messages, ...second.messages].map((row: any) => row.id.message_id)).size).toBe(4);
    expect(
      (await call("search_messages", { keyword: "Confirmed", sender: "wxid_buyer", after: "2023-11-14T22:13:21Z" }))
        .messages,
    ).toHaveLength(1);
    await expect(call("read_timeline", { chat: "factory@chatroom", after: "2023-11-14 22:13:21" })).rejects.toThrow(
      "explicit time zone",
    );
    await expect(call("read_timeline", { chat: "factory@chatroom", from_me: false })).rejects.toThrow(
      "no own-account identity",
    );
  });

  it("reports an empty or missing archive without claiming successful capture", async () => {
    await rm(root, { recursive: true });
    const result = await call("get_status");
    expect(result.status).toMatchObject({
      readiness: "waiting_for_exports",
      archive_exists: false,
      messages: 0,
      last_capture_result: null,
    });
    expect((await call("search_messages", { keyword: "test" })).messages).toEqual([]);
  });

  it("ignores rsync partials, reports malformed exports, and recovers on replacement", async () => {
    await mkdir(join(root, ".rsync-partial"));
    await writeFile(join(root, ".rsync-partial", batch), "invalid");
    const path = join(root, `${"c".repeat(64)}.jsonl`);
    await writeFile(path, '{"type":');
    expect((await call("get_status")).status.readiness).toBe("degraded");
    await rm(path);
    expect((await call("get_status")).status.readiness).toBe("ready");
  });

  it("refuses symlink media and traversal through stored metadata", async () => {
    const manifestPath = join(root, "attachments", `${mediaId}.json`);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const filePath = join(root, "attachments", basenameFromStored(manifest));
    await rm(filePath);
    await symlink("/etc/hosts", filePath);
    await expect(call("download_attachment", { attachment_id: mediaId })).rejects.toThrow("not been received");
    manifest.stored.sha256 = "../outside";
    await writeFile(manifestPath, JSON.stringify(manifest));
    await expect(call("download_attachment", { attachment_id: mediaId })).rejects.toThrow("not been received");
    expect(downloaded).toBeUndefined();
  });

  it.each(["corrupt bytes", "replaced original"])(
    "invalidates a multi-chunk attachment with %s before completion",
    async (mode) => {
      const bytes = Buffer.alloc(131072, 11);
      const hash = createHash("sha256").update(bytes).digest("hex");
      const relative = "attachments/" + hash + ".zip";
      const path = join(root, relative);
      if (mode === "corrupt bytes") bytes[bytes.length - 1] = 0;
      await writeFile(path, bytes);
      const fingerprint = fileFingerprint(await fsPromises.lstat(path));
      const transfer = withArchiveAttachment(root, relative, fingerprint, undefined, async (attachment) => {
        const reader = attachment.body.getReader();
        await reader.read();
        if (mode === "replaced original") {
          await writeFile(path + ".replacement", bytes);
          await rename(path + ".replacement", path);
        }
        while (!(await reader.read()).done) {}
      });
      await expect(transfer).rejects.toThrow(mode === "corrupt bytes" ? "exported hash" : "changed during download");
    },
  );

  it("streams downloads above the buffer limit and refuses symlink archive directories", async () => {
    context.transitFiles = { ...context.transitFiles!, maxBytes: 1 };
    await expect(call("download_attachment", { attachment_id: mediaId })).resolves.toMatchObject({
      file: { sizeBytes: expect.any(Number) },
    });
    await rm(join(root, "attachments"), { recursive: true });
    await symlink("/tmp", join(root, "attachments"));
    await expect(call("get_status")).rejects.toThrow("not symlinks");
  });
});

function basenameFromStored(manifest: Record<string, any>): string {
  const stored = optionalRecord(manifest.stored)!;
  return `${stored.sha256}.${stored.format}`;
}

describe("incremental transit exports", () => {
  async function inventory(): Promise<any> {
    await call("export_inventory");
    return JSON.parse(await downloaded!.text());
  }
  async function batchPage(entry: any, extra = {}): Promise<any> {
    const response = await call("export_batch", { path: entry.path, fingerprint: entry.fingerprint, ...extra });
    expect(JSON.stringify(response).length).toBeLessThan(1024);
    return JSON.parse(await downloaded!.text());
  }
  it("inventory never parses content, notices same-size/backdated changes and atomic replacement", async () => {
    const first = await inventory();
    const path = join(root, batch);
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace("Friday", "Monday"));
    await utimes(path, new Date(1), new Date(1));
    const second = await inventory();
    const replacement = join(root, ".replacement");
    await writeFile(replacement, text);
    await utimes(replacement, new Date(1), new Date(1));
    await rename(replacement, path);
    const replaced = await inventory();
    expect(replaced.files.find((f: any) => f.path === batch).fingerprint).not.toBe(
      second.files.find((f: any) => f.path === batch).fingerprint,
    );
    expect(second.files.find((f: any) => f.path === batch).fingerprint).not.toBe(
      first.files.find((f: any) => f.path === batch).fingerprint,
    );
    expect((await batchPage(first.files.find((f: any) => f.path === batch))).status).toBe("retry");
    await writeFile(path, "malformed");
    expect((await inventory()).available).toBe(true);
    expect((await batchPage((await inventory()).files.find((f: any) => f.path === batch))).status).toBe("retry");
  });
  it("exports exact IDs/raw/quotes via transit, supports selected records and notices late bytes", async () => {
    const entry = (await inventory()).files.find((f: any) => f.path === batch);
    const page = await batchPage(entry);
    expect(page.status).toBe("ok");
    expect(page.messages[0].message.raw.server_id).toBe("9223372036854775806");
    const legacy = await call("read_timeline", { chat: "factory@chatroom", include_raw: true, order: "asc" });
    expect(page.messages.map((r: any) => r.message.id.message_id)).toEqual(
      legacy.messages.map((r: any) => r.id.message_id),
    );
    const file = page.messages.find((r: any) => r.message.kind === "file");
    const payload = file.message.attachment.archive_path;
    const bytes = await readFile(join(root, payload));
    await rm(join(root, payload));
    const pending = await batchPage(entry, { message_ids: [file.message.id.message_id] });
    expect(pending.messages).toHaveLength(1);
    expect(pending.messages[0].message.attachment.available).toBe(false);
    await writeFile(join(root, payload), bytes);
    expect(
      (await batchPage(entry)).messages.find((r: any) => r.message.kind === "file").message.attachment.available,
    ).toBe(true);
    await call("download_attachment", {
      attachment_id: mediaId,
      batch_path: entry.path,
      batch_fingerprint: entry.fingerprint,
      message_id: file.message.id.message_id,
    });
    expect(await downloaded!.text()).toBe(bytes.toString());
  });
  it("preserves an individual message above one MiB and refuses incomplete or unsafe paths", async () => {
    const text = await readFile(join(root, batch), "utf8");
    await writeFile(join(root, batch), text.replace("Friday", "x".repeat(1091484)));
    const entry = (await inventory()).files.find((f: any) => f.path === batch);
    const page = await batchPage(entry);
    expect(page.messages[0].message.text.length).toBeGreaterThan(1048576);
    await writeFile(join(root, batch), text.trimEnd());
    expect((await batchPage((await inventory()).files.find((f: any) => f.path === batch))).status).toBe("retry");
    await rm(join(root, batch));
    await symlink("/etc/hosts", join(root, batch));
    await expect(inventory()).rejects.toThrow("symlink");
  });
});

it("synthetic 47000-manifest inventory does no content reads", async () => {
  for (let offset = 0; offset < 47000; offset += 128) {
    await Promise.all(
      Array.from({ length: Math.min(128, 47000 - offset) }, (_, i) =>
        writeFile(
          join(root, "attachments", `${(offset + i).toString(16).padStart(64, "0")}.json`),
          "intentionally invalid JSON",
        ),
      ),
    );
  }
  const start = performance.now();
  await call("export_inventory");
  const inventoryMs = performance.now() - start;
  const inventory = JSON.parse(await downloaded!.text());
  expect(inventory.files.length).toBe(47003);
  expect(downloaded!.size).toBeGreaterThan(1048576);
  console.log(
    JSON.stringify({ synthetic: true, files: inventory.files.length, inventoryMs, transitBytes: downloaded!.size }),
  );
}, 60000);

it("unchanged inventories do not open content or build snapshots", async () => {
  const opened = vi.spyOn(fsPromises, "open").mockClear();
  const snapshot = vi.spyOn(context.archive, "snapshot");
  try {
    await call("export_inventory");
    const first = await downloaded!.text();
    await call("export_inventory");
    expect(await downloaded!.text()).toBe(first);
    expect(opened).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    const file = JSON.parse(first).files.find((entry: any) => entry.path === batch);
    await call("export_batch", { path: file.path, fingerprint: file.fingerprint });
    expect(opened).toHaveBeenCalled();
  } finally {
    opened.mockRestore();
    snapshot.mockRestore();
  }
});

it("rejects same-size writes during reads", async () => {
  const path = join(root, batch),
    text = await readFile(path, "utf8");
  const signal = {
    throwIfAborted() {
      writeFileSync(path, text.replace("Friday", "Monday"));
    },
  } as AbortSignal;
  await expect(readArchiveFile(path, Number.MAX_SAFE_INTEGER, signal)).rejects.toThrow("changed while reading");
});

it("corrupt media does not hold text hostage and stays unacknowledged until repaired", async () => {
  const path = join(root, "attachments", `${mediaId}.json`),
    original = await readFile(path, "utf8");
  await writeFile(path, "{unfinished");
  await call("export_inventory");
  const entry = JSON.parse(await downloaded!.text()).files.find((file: any) => file.path === batch);
  await call("export_batch", { path: entry.path, fingerprint: entry.fingerprint });
  const pending = JSON.parse(await downloaded!.text());
  expect(pending.status).toBe("ok");
  expect(pending.messages).toHaveLength(4);
  expect(pending.warnings).toHaveLength(1);
  expect(
    pending.messages.find((row: any) => row.message.kind === "file").dependencies[`attachments/${mediaId}.json`],
  ).toBeNull();
  await writeFile(path, original);
  await call("export_batch", { path: entry.path, fingerprint: entry.fingerprint });
  const repaired = JSON.parse(await downloaded!.text());
  expect(repaired.warnings).toEqual([]);
  expect(repaired.messages.find((row: any) => row.message.kind === "file").message.media_inventory).toEqual(
    JSON.parse(original),
  );
});

it("resolves contact changes for old messages and keeps the original attachment identity", async () => {
  const directory = join(root, "contacts.json");
  await writeFile(directory, JSON.stringify({ "factory@chatroom": "Factory", "wxid_supplier": "Supplier" }));
  const timeline = await call("read_timeline", { chat: "Factory", sender: "Supplier", type: "file" });
  const message = timeline.messages[0];
  expect(message).toMatchObject({
    sender: "Supplier",
    sender_wxid: "wxid_supplier",
    chat: { talker: "factory@chatroom", display_name: "Factory" },
    attachment: { attachment_id: mediaId, available: true },
  });
  await writeFile(directory, JSON.stringify({ "factory@chatroom": "Factory", "wxid_supplier": "Renamed supplier" }));
  await call("export_inventory");
  const { files } = JSON.parse(await downloaded!.text());
  const entry = files.find((file: { path: string }) => file.path === batch);
  await call("export_batch", { path: batch, fingerprint: entry.fingerprint, message_ids: [message.id.message_id] });
  const page = JSON.parse(await downloaded!.text());
  expect(page.messages[0].message).toMatchObject({
    sender: "Renamed supplier",
    sender_wxid: "wxid_supplier",
    attachment: { attachment_id: mediaId, available: true },
  });
});
