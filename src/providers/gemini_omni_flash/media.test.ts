import type { TransitFileStore } from "../../core/types.ts";

import { expect, it, vi } from "vitest";
import { readOmniInteractionResult } from "./interaction.ts";
import { deliverOmniVideo, prepareOmniMedia } from "./media.ts";
import { readOmniResponse } from "./response.ts";
import { geminiOmniFlashActionHandlers } from "./runtime.ts";

function makeStore(maxBytes: number): TransitFileStore {
  return {
    maxBytes,
    create: vi.fn(async (file: File) => ({
      fileId: "video",
      downloadUrl: "https://example.com/video",
      sizeBytes: file.size,
      name: file.name,
      mimeType: file.type,
    })),
    read: vi.fn(async () => {
      throw new Error("Unexpected read");
    }),
    delete: vi.fn(async () => true),
  };
}

it("checks decoded inline size against the store limit even when base64 padding rounds up", async () => {
  const store = makeStore(1);
  await expect(
    readOmniInteractionResult(
      "task",
      Response.json({
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "video", data: "YWI=" }] }],
      }),
      { apiKey: "key", fetcher: vi.fn(), transitFiles: store },
    ),
  ).rejects.toThrow("exceeds 1 bytes");
  expect(store.create).not.toHaveBeenCalled();
});

it("streams URI output without using the buffered store method", async () => {
  const store = makeStore(100 * 1024 * 1024);
  let size = 0;
  store.createFromStream = vi.fn(async ({ body }) => {
    for await (const chunk of body) size += chunk.byteLength;
    return {
      fileId: "video",
      downloadUrl: "https://example.com/video",
      sizeBytes: size,
      name: "video.mp4",
      mimeType: "video/mp4",
    };
  });
  const fetcher = vi.fn(async (url: string | URL | Request) =>
    String(url).includes(":download")
      ? new Response(new Uint8Array(9 * 1024 * 1024))
      : Response.json({ state: "ACTIVE" }),
  );
  const result = await deliverOmniVideo(
    { uri: "https://generativelanguage.googleapis.com/v1beta/files/video" },
    { apiKey: "key", fetcher, transitFiles: store },
  );
  expect(result).toMatchObject({ state: "succeeded", fileSize: 9 * 1024 * 1024 });
  expect(store.create).not.toHaveBeenCalled();
});

it.each([2, 100 * 1024 * 1024])(
  "rejects URI output before buffering beyond the effective limit (%s)",
  async (maxBytes) => {
    const store = makeStore(maxBytes);
    const fetcher = vi.fn(async (url: string | URL | Request) =>
      String(url).includes(":download")
        ? new Response("abc", { headers: { "content-length": String(9 * 1024 * 1024) } })
        : Response.json({ state: "ACTIVE" }),
    );
    await expect(
      deliverOmniVideo(
        { uri: "https://generativelanguage.googleapis.com/v1beta/files/video" },
        { apiKey: "key", fetcher, transitFiles: store },
      ),
    ).rejects.toThrow(`exceeds ${Math.min(maxBytes, 8 * 1024 * 1024)} bytes`);
    expect(store.create).not.toHaveBeenCalled();
  },
);

it("rejects oversized interaction JSON before parsing inline media", async () => {
  await expect(
    readOmniResponse(new Response("{}", { headers: { "content-length": String(13 * 1024 * 1024) } })),
  ).rejects.toThrow();
});

function zeroStream(size: number): ReadableStream<Uint8Array> {
  let remaining = size;
  return new ReadableStream({
    pull(controller) {
      if (!remaining) {
        controller.close();
        return;
      }
      const length = Math.min(remaining, 65536);
      remaining -= length;
      controller.enqueue(new Uint8Array(length));
    },
  });
}

function streamingStore(maxBytes = 100 * 1024 * 1024): TransitFileStore {
  const store = makeStore(maxBytes);
  let lastSize = 0;
  let nextId = 0;
  store.createFromStream = vi.fn(async ({ body, name, mimeType }) => {
    let size = 0;
    for await (const chunk of body) size += chunk.byteLength;
    lastSize = size;
    return { fileId: String(nextId++), downloadUrl: "https://example.com/video", sizeBytes: size, name, mimeType };
  });
  store.response = async () => new Response(zeroStream(lastSize));
  return store;
}

function largeInteraction(tail = '"}]}],"status":"completed"}'): Response {
  const encoder = new TextEncoder();
  let remaining = 12 * 1024 * 1024;
  let started = false;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (!started) {
          started = true;
          controller.enqueue(encoder.encode('{"steps":[{"type":"model_output","content":[{"type":"video","data":"'));
          return;
        }
        if (remaining) {
          const length = Math.min(remaining, 65536);
          remaining -= length;
          controller.enqueue(encoder.encode("A".repeat(length)));
          return;
        }
        controller.enqueue(encoder.encode(tail));
        controller.close();
      },
    }),
  );
}

it("streams a completed inline video larger than 8 MiB", async () => {
  const store = streamingStore();
  const result = await geminiOmniFlashActionHandlers.get_video_generation(
    { taskId: "task" },
    {
      apiKey: "key",
      fetcher: async (url, init) => {
        expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/interactions/task");
        expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("key");
        return largeInteraction();
      },
      transitFiles: store,
    },
  );
  expect(result).toMatchObject({ state: "succeeded", fileSize: 9 * 1024 * 1024 });
  expect(store.create).not.toHaveBeenCalled();
  expect(store.delete).not.toHaveBeenCalled();
});

it("removes staged output when the rest of the interaction is malformed", async () => {
  const store = streamingStore();
  await expect(
    readOmniInteractionResult("task", largeInteraction('"}]}],broken'), {
      apiKey: "key",
      fetcher: vi.fn(),
      transitFiles: store,
    }),
  ).rejects.toThrow();
  expect(store.delete).toHaveBeenCalledWith("0");
});

it("uploads a source larger than 8 MiB through staged storage and cleans it up", async () => {
  const store = streamingStore();
  let uploadedSize = 0;
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === "https://8.8.8.8/video")
      return new Response(zeroStream(9 * 1024 * 1024), { headers: { "content-type": "video/mp4" } });
    if (String(url).endsWith("/upload/v1beta/files")) {
      expect(new Headers(init?.headers).get("x-goog-upload-header-content-length")).toBe(String(9 * 1024 * 1024));
      expect(new Headers(init?.headers).get("x-goog-upload-header-content-type")).toBe("video/mp4");
      return new Response(null, {
        headers: { "x-goog-upload-url": "https://generativelanguage.googleapis.com/upload/session" },
      });
    }
    const body = init?.body;
    expect(body).toBeInstanceOf(ReadableStream);
    for await (const chunk of body as ReadableStream<Uint8Array>) uploadedSize += chunk.byteLength;
    return Response.json({
      file: {
        name: "files/input",
        state: "ACTIVE",
        uri: "https://generativelanguage.googleapis.com/v1beta/files/input",
      },
    });
  });
  const result = await prepareOmniMedia([{ type: "video", uri: "https://8.8.8.8/video" }], {
    apiKey: "key",
    fetcher,
    transitFiles: store,
  });
  expect(uploadedSize).toBe(9 * 1024 * 1024);
  expect(result[0]?.mime_type).toBe("video/mp4");
  expect(store.create).not.toHaveBeenCalled();
  expect(store.delete).toHaveBeenCalledWith("0");
});

it("returns terminal failure and deletes partial output for an incomplete interaction", async () => {
  const store = streamingStore();
  const result = await readOmniInteractionResult(
    "task",
    Response.json({
      status: "incomplete",
      steps: [{ type: "model_output", content: [{ type: "video", data: "YWJj" }] }],
    }),
    { apiKey: "key", fetcher: vi.fn(), transitFiles: store },
  );
  expect(result).toMatchObject({ state: "failed", error: { message: "Interaction incomplete" } });
  expect(store.delete).toHaveBeenCalledWith("0");
});

it("returns file processing failures as terminal task failures", async () => {
  const result = await deliverOmniVideo(
    { uri: "https://generativelanguage.googleapis.com/v1beta/files/output" },
    {
      apiKey: "key",
      transitFiles: makeStore(100),
      fetcher: async () => Response.json({ state: "FAILED", error: { message: "Transcoding failed" } }),
    },
  );
  expect(result).toEqual({ state: "failed", error: { message: "Transcoding failed" } });
});

it("deletes finalized Google inputs when a later input fails without masking that failure", async () => {
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "DELETE") throw new Error("Cleanup unavailable");
    if (String(url) === "https://8.8.8.8/second") return new Response(null, { status: 404 });
    if (String(url) === "https://8.8.8.8/first")
      return new Response("image", { headers: { "content-type": "image/png" } });
    if (String(url).endsWith("/upload/v1beta/files"))
      return new Response(null, {
        headers: { "x-goog-upload-url": "https://generativelanguage.googleapis.com/upload/session" },
      });
    await new Response(init?.body).arrayBuffer();
    return Response.json({
      file: {
        name: "files/first",
        state: "ACTIVE",
        uri: "https://generativelanguage.googleapis.com/v1beta/files/first",
      },
    });
  });
  await expect(
    prepareOmniMedia(
      [
        { type: "image", uri: "https://8.8.8.8/first" },
        { type: "image", uri: "https://8.8.8.8/second" },
      ],
      { apiKey: "key", fetcher, transitFiles: streamingStore() },
    ),
  ).rejects.toThrow("download failed with HTTP 404");
  expect(fetcher).toHaveBeenCalledWith(
    "https://generativelanguage.googleapis.com/v1beta/files/first",
    expect.objectContaining({ method: "DELETE" }),
  );
});

it.each([
  [404, "invalid_input"],
  [400, "invalid_input"],
  [401, "provider_error"],
  [403, "provider_error"],
  [429, "rate_limited"],
])("preserves non-auth error classification for HTTP %s", async (status, code) => {
  await expect(readOmniResponse(new Response("upstream error", { status: Number(status) }))).rejects.toMatchObject({
    code,
  });
});
