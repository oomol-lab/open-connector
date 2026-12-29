import type { TransitFileStore } from "../../core/types.ts";

import { Validator } from "@cfworker/json-schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withProviderNetworkPolicy } from "../../core/provider-network-policy.ts";
import { createProviderFetch } from "../provider-runtime.ts";
import { youtubeActions } from "./actions.ts";
import { youtubeActionHandlers } from "./runtime.ts";

function fixture() {
  const file = new File(["video bytes"], "video.mp4", { type: "video/mp4" });
  const read = vi.fn(async () => ({ file, sizeBytes: file.size, name: file.name, mimeType: file.type }));
  const transitFiles: TransitFileStore = {
    maxBytes: 512 * 1024 * 1024,
    read,
    create: vi.fn(),
    delete: vi.fn(),
  };
  const transport = vi.fn<typeof fetch>();
  const context = { accessToken: "fixture-token", transitFiles, fetcher: createProviderFetch({ fetch: transport }) };
  return { file, read, transport, context };
}

const upload = youtubeActionHandlers.upload_video_from_url;

describe("YouTube upload sources", () => {
  beforeEach(() => vi.stubEnv("OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK", "true"));
  afterEach(() => vi.unstubAllEnvs());

  it("uploads transit file bytes directly without fetching a local download URL", async () => {
    const { file, read, transport, context } = fixture();
    transport
      .mockResolvedValueOnce(new Response(null, { headers: { location: "https://www.googleapis.com/upload/session" } }))
      .mockResolvedValueOnce(Response.json({ id: "video-1" }));

    await expect(upload({ file: { fileId: "local-file" }, title: "Test" }, context)).resolves.toMatchObject({
      video: { id: "video-1" },
    });
    expect(read).toHaveBeenCalledWith("local-file");
    expect(transport).toHaveBeenCalledTimes(2);
    const [url, init] = transport.mock.calls[0]!;
    expect(String(url)).toContain("https://www.googleapis.com/upload/youtube/v3/videos?");
    expect(new Headers(init?.headers).get("x-upload-content-type")).toBe("video/mp4");
    expect(new Headers(init?.headers).get("x-upload-content-length")).toBe(String(file.size));
    expect(await new Response(transport.mock.calls[1]![1]?.body).text()).toBe("video bytes");
  });

  it("preserves public URL uploads", async () => {
    const { read, transport, context } = fixture();
    transport
      .mockResolvedValueOnce(new Response("remote video", { headers: { "content-type": "video/mp4" } }))
      .mockResolvedValueOnce(new Response(null, { headers: { location: "https://www.googleapis.com/upload/session" } }))
      .mockResolvedValueOnce(Response.json({ id: "video-2" }));
    await expect(
      upload({ mediaUrl: "https://media.example/video.mp4", title: "Test" }, context),
    ).resolves.toMatchObject({
      video: { id: "video-2" },
    });
    expect(read).not.toHaveBeenCalled();
    expect(await new Response(transport.mock.calls[2]![1]?.body).text()).toBe("remote video");
  });

  it.each([{}, { file: { fileId: "local-file" }, mediaUrl: "https://media.example/video.mp4" }])(
    "rejects missing or ambiguous sources before I/O (%j)",
    async (source) => {
      const { read, transport, context } = fixture();
      await expect(upload({ ...source, title: "Test" }, context)).rejects.toThrow("Exactly one");
      expect(read).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it("rejects files over the upload limit before sending to YouTube", async () => {
    const { read, transport, context, file } = fixture();
    read.mockResolvedValueOnce({ file, name: file.name, mimeType: file.type, sizeBytes: 256 * 1024 * 1024 + 1 });
    await expect(upload({ file: { fileId: "large-file" }, title: "Test" }, context)).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });

  it("propagates missing or expired transit file errors without falling back to a URL", async () => {
    const { read, transport, context } = fixture();
    const error = new Error("Transit file not found");
    read.mockRejectedValueOnce(error);
    await expect(upload({ file: { fileId: "expired-file" }, title: "Test" }, context)).rejects.toBe(error);
    expect(transport).not.toHaveBeenCalled();
  });

  it.each(["http://10.0.0.2/internal/export", "http://localhost:3000/api/files/local-file"])(
    "rejects private and loopback source URLs even with runtime permission (%s)",
    async (mediaUrl) => {
      const { transport, context } = fixture();
      await withProviderNetworkPolicy({ allowPrivateNetwork: true }, () =>
        expect(upload({ mediaUrl, title: "Test" }, context)).rejects.toThrow(),
      );
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it("rejects redirects from public upload sources into private networks", async () => {
    const { transport, context } = fixture();
    transport.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "http://10.0.0.2/export" } }),
    );
    context.fetcher = createProviderFetch({ fetch: transport, allowPrivateNetwork: () => true });
    await expect(upload({ mediaUrl: "https://media.example/video.mp4", title: "Test" }, context)).rejects.toThrow(
      "private",
    );
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("validates exactly one upload source in the public action schema", () => {
    const action = youtubeActions.find((action) => action.name === "upload_video_from_url")!;
    const validator = new Validator(action.inputSchema);
    expect(validator.validate({ title: "Test", file: { fileId: "local-file" } }).valid).toBe(true);
    expect(validator.validate({ title: "Test", mediaUrl: "https://media.example/video.mp4" }).valid).toBe(true);
    expect(validator.validate({ title: "Test" }).valid).toBe(false);
    expect(
      validator.validate({ title: "Test", file: { fileId: "local-file" }, mediaUrl: "https://media.example/video.mp4" })
        .valid,
    ).toBe(false);
  });
});

describe("YouTube updates", () => {
  const currentVideo = {
    id: "video-1",
    snippet: {
      title: "Old title",
      description: "Long description",
      tags: ["one", "two"],
      categoryId: "27",
      defaultLanguage: "fr",
      defaultAudioLanguage: "fr",
      channelTitle: "Read-only",
    },
    status: {
      uploadStatus: "processed",
      privacyStatus: "private",
      publishAt: "2030-01-01T00:00:00Z",
      license: "creativeCommon",
      embeddable: true,
      publicStatsViewable: true,
      selfDeclaredMadeForKids: false,
      madeForKids: false,
    },
  };

  async function update(action: "update_video" | "update_playlist", current: unknown, input: Record<string, unknown>) {
    const { transport, context } = fixture();
    transport
      .mockResolvedValueOnce(Response.json({ items: current ? [current] : [] }))
      .mockResolvedValueOnce(Response.json({ id: "updated" }));
    await youtubeActionHandlers[action](input, context);
    const [url, init] = transport.mock.calls.at(-1)!;
    return { url: new URL(String(url)), method: init?.method, body: JSON.parse(String(init?.body)) };
  }

  it("keeps the video metadata an update leaves out", async () => {
    const { method, body } = await update("update_video", currentVideo, { videoId: "video-1", title: "New title" });
    expect(method).toBe("PUT");
    expect(body).toEqual({
      id: "video-1",
      snippet: {
        title: "New title",
        description: "Long description",
        tags: ["one", "two"],
        categoryId: "27",
        defaultLanguage: "fr",
        defaultAudioLanguage: "fr",
      },
      status: {
        privacyStatus: "private",
        publishAt: "2030-01-01T00:00:00Z",
        license: "creativeCommon",
        embeddable: true,
        publicStatsViewable: true,
        selfDeclaredMadeForKids: false,
      },
    });
  });

  it("applies explicit video changes, including clearing the description", async () => {
    const { body } = await update("update_video", currentVideo, {
      videoId: "video-1",
      title: "New title",
      description: "",
      tags: ["three"],
      categoryId: "22",
      privacyStatus: "public",
    });
    expect(body.snippet).toMatchObject({ description: "", tags: ["three"], categoryId: "22" });
    expect(body.status).toMatchObject({ privacyStatus: "public", embeddable: true });
    expect(body.status).not.toHaveProperty("publishAt");
  });

  it("keeps the playlist description when only the title changes", async () => {
    const current = { snippet: { title: "Old", description: "About this list", defaultLanguage: "en" } };
    const { url, body } = await update("update_playlist", current, { playlistId: "PL1", title: "New" });
    expect(url.searchParams.get("part")).toBe("snippet");
    expect(body).toEqual({
      id: "PL1",
      snippet: { title: "New", description: "About this list", defaultLanguage: "en" },
    });
  });

  it("keeps playlist translations, without the entry that mirrors the old title", async () => {
    const french = { title: "Ma liste", description: "Bonjour" };
    const current = {
      snippet: { title: "Old", description: "About", defaultLanguage: "en" },
      localizations: { en: { title: "Old", description: "About" }, fr: french },
    };
    const { url, body } = await update("update_playlist", current, { playlistId: "PL1", title: "New" });
    expect(url.searchParams.get("part")).toBe("snippet,localizations");
    expect(body.localizations).toEqual({ fr: french });
  });

  it("clears the playlist description when asked to", async () => {
    const current = { snippet: { title: "Old", description: "About this list" } };
    const { body } = await update("update_playlist", current, { playlistId: "PL1", title: "New", description: "" });
    expect(body.snippet).toEqual({ title: "New", description: "" });
  });

  it("does not send an update when the video cannot be read", async () => {
    await expect(update("update_video", undefined, { videoId: "missing", title: "New" })).rejects.toMatchObject({
      status: 404,
    });
  });
});
