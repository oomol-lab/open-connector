import type { TransitFileStore } from "../../core/types.ts";

import { expect, it, vi } from "vitest";
import { deliverOmniVideo } from "./media.ts";
import { readOmniResponse } from "./response.ts";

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
    deliverOmniVideo({ data: "YWI=" }, { apiKey: "key", fetcher: vi.fn(), transitFiles: store }),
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
  expect(result?.fileSize).toBe(9 * 1024 * 1024);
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
