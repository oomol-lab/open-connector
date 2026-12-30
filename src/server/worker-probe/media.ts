import type { TransitFileStore } from "../../core/types.ts";
import type { BilibiliActionContext } from "../../providers/bilibili/runtime.ts";

import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createCipheriv, createHash } from "node:crypto";
import { uploadBilibiliVideo } from "../../providers/bilibili/upload.ts";
import { withTransitUploadSource } from "../../providers/provider-files.ts";
import { weixinBotActionHandlers } from "../../providers/weixin_bot/runtime.ts";
import { transitFileResponse } from "../files/transit-file-store.ts";

function streamingStore(size: number, open: () => ReadableStream<Uint8Array>): TransitFileStore {
  return {
    maxBytes: size,
    async create() {
      throw new Error("Expected a streaming download");
    },
    async read() {
      throw new Error("Expected a streaming upload");
    },
    async delete() {
      throw new Error("The source belongs to the caller");
    },
    async response() {
      return transitFileResponse(open(), { name: "文.txt", sizeBytes: size, mimeType: "text/plain" });
    },
  };
}

export async function checkBilibili(): Promise<void> {
  const part = 10 * 1024 * 1024;
  for (const size of [65539, 10 * part + 17]) {
    const parts: number[] = [];
    let completed = false;
    const context: BilibiliActionContext = {
      accessToken: "probe",
      clientId: "app",
      appSecret: "secret",
      transitFiles: streamingStore(size, () => {
        let remaining = size;
        return new ReadableStream({
          pull(controller) {
            if (!remaining) return controller.close();
            const length = Math.min(remaining, 127971);
            remaining -= length;
            controller.enqueue(new Uint8Array(length).fill(42));
          },
        });
      }),
      async fetcher(input, init) {
        const url = new URL(String(input));
        if (url.hostname === "openupos.bilivideo.com") {
          assert.equal(url.searchParams.get("upload_token"), "token");
          if (size > 10 * part) assert.equal(url.searchParams.get("part_number"), String(parts.length + 1));
          const body = new Response(init?.body).body!;
          let length = 0;
          await body.pipeTo(
            new WritableStream({
              write(chunk) {
                assert.equal(chunk[0], 42);
                assert.equal(chunk.at(-1), 42);
                length += chunk.length;
              },
            }),
          );
          parts.push(length);
        } else {
          const headers = new Headers(init?.headers);
          assert.match(headers.get("authorization") ?? "", /^[a-f0-9]{64}$/);
          assert.match(headers.get("x-bili-content-md5") ?? "", /^[a-f0-9]{32}$/);
          if (url.pathname.endsWith("/complete")) completed = true;
        }
        return Response.json({ code: 0, data: { upload_token: "token" } });
      },
    };
    const token = await withTransitUploadSource({ fileId: "video" }, context, (video) =>
      uploadBilibiliVideo(context, video),
    );
    assert.equal(token, "token");
    assert.equal(completed, size > 10 * part);
    assert.deepEqual(parts, size > 10 * part ? [...Array<number>(10).fill(part), 17] : [size]);
  }
}

export async function checkWeixin(): Promise<void> {
  const originalFetch = globalThis.fetch;
  try {
    for (const size of [0, 16, 65539]) {
      const raw = Buffer.alloc(size, 42);
      if (size > 16) raw.set([137, 80, 78, 71, 13, 10, 26, 10]);
      const chunks = (bytes: Uint8Array) =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            if (bytes.length) controller.enqueue(bytes.subarray(0, 3));
            if (bytes.length > 3) controller.enqueue(bytes.subarray(3));
            controller.close();
          },
        });
      const store = streamingStore(size, () => chunks(raw));
      let encrypted: Buffer;
      let item: unknown;
      let uploaded: Buffer;
      store.createFromStream = async ({ body, name, mimeType }) => {
        assert.deepEqual(Buffer.from(await new Response(body).arrayBuffer()), raw);
        return { fileId: "out", downloadUrl: "https://example.test/out", name, mimeType, sizeBytes: size };
      };
      globalThis.fetch = async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/upload")) {
          uploaded = Buffer.from(await new Response(init?.body).arrayBuffer());
          assert.deepEqual(uploaded, encrypted);
          return new Response(null, { headers: { "x-encrypted-param": "media" } });
        }
        assert.ok(path.endsWith("/download"));
        return new Response(chunks(uploaded));
      };
      const fetcher: typeof fetch = async (input, init) => {
        const body = JSON.parse(String(init?.body));
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/getuploadurl")) {
          assert.equal(body.rawsize, size);
          assert.equal(body.rawfilemd5, createHash("md5").update(raw).digest("hex"));
          const cipher = createCipheriv("aes-128-ecb", Buffer.from(body.aeskey, "hex"), null);
          encrypted = Buffer.concat([cipher.update(raw), cipher.final()]);
          assert.equal(body.filesize, encrypted.length);
          return Response.json({ upload_param: "upload" });
        }
        if (path.endsWith("/sendmessage")) item = body.msg.item_list[0];
        return new Response('{"message_id":9007199254740995,"typing_ticket":"ticket","get_updates_buf":"cursor"}');
      };
      const ctx = { fetcher, transitFiles: store, botToken: "probe", accountId: "bot" };
      const target = { toUserId: "recipient", contextToken: "reply" };
      const sent = await weixinBotActionHandlers.send_media(
        { ...target, file: { fileId: "in" }, mediaType: size > 16 ? "image" : "file" },
        ctx,
      );
      assert.equal(sent.messageId, "9007199254740995");

      const { file } = await weixinBotActionHandlers.download_media({ item }, ctx);
      assert.deepEqual(file, {
        fileId: "out",
        downloadUrl: "https://example.test/out",
        sizeBytes: size,
        name: size > 16 ? "weixin-image.png" : "文.txt",
        mimeType: size > 16 ? "image/png" : "text/plain",
      });
      if (size === 16) {
        // A changed file can still have the same PKCS#7-padded upload length.
        for (const replacement of [Buffer.alloc(16, 43), Buffer.alloc(17, 42)]) {
          let first = true;
          const changed = streamingStore(size, () => {
            const data = first ? raw : replacement;
            first = false;
            return chunks(data);
          });
          item = undefined;
          await assert.rejects(
            weixinBotActionHandlers.send_media(
              { ...target, file: { fileId: "in" }, mediaType: "file" },
              { ...ctx, transitFiles: changed },
            ),
            /changed during upload/,
          );
          assert.equal(item, undefined);
        }
      }
      if (!size) {
        assert.equal((await weixinBotActionHandlers.get_updates({}, ctx)).nextCursor, "cursor");
        assert.equal(
          (await weixinBotActionHandlers.send_message({ ...target, text: "Hello" }, ctx)).messageId,
          "9007199254740995",
        );
        assert.equal(
          (await weixinBotActionHandlers.send_typing({ ...target, userId: "recipient", status: "typing" }, ctx)).status,
          "typing",
        );
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}
