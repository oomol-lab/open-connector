import { describe, expect, it } from "vitest";
import { seedanceActionHandlers } from "./runtime.ts";

describe("Seedance runtime", () => {
  it("defaults to Seedance 2.5 and supports 10000-char prompts, audio-only refs, and edit defaults", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const context = {
      apiKey: "test-key",
      fetcher: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ id: `task-${bodies.length}` });
      }) as unknown as typeof fetch,
    };

    const longPrompt = "中".repeat(10_000);
    await expect(
      seedanceActionHandlers.submit_video_generation(
        {
          prompt: longPrompt,
          audios: [{ url: "https://example.com/audio.mp3" }],
          duration: 30,
        },
        context,
      ),
    ).resolves.toEqual({ taskId: "task-1" });

    expect(bodies[0]).toMatchObject({
      model: "doubao-seedance-2-5-260628",
      duration: 30,
      ratio: "adaptive",
      content: [
        { type: "text", text: longPrompt },
        {
          type: "audio_url",
          audio_url: { url: "https://example.com/audio.mp3" },
          role: "reference_audio",
        },
      ],
    });

    await expect(
      seedanceActionHandlers.submit_video_generation(
        {
          omniReferenceTaskType: "edit",
          videos: [{ url: "https://example.com/ref.mp4" }],
        },
        context,
      ),
    ).resolves.toEqual({ taskId: "task-2" });

    expect(bodies[1]).toMatchObject({
      model: "doubao-seedance-2-5-260628",
      omni_reference_task_type: "edit",
      duration: -1,
      ratio: "adaptive",
    });

    await expect(
      seedanceActionHandlers.submit_video_generation(
        {
          images: [{ url: "https://example.com/first.png" }],
          duration: 4,
        },
        context,
      ),
    ).resolves.toEqual({ taskId: "task-3" });

    expect(bodies[2]).toMatchObject({
      model: "doubao-seedance-2-5-260628",
      duration: 4,
      ratio: "adaptive",
    });
  });

  it.each([
    {
      name: "retired 2.0",
      input: { model: "doubao-seedance-2-0-260128", prompt: "A boat" },
    },
    {
      name: "retired 2.0 fast",
      input: { model: "doubao-seedance-2-0-fast-260128", prompt: "A boat" },
    },
    {
      name: "retired 2.0 mini",
      input: { model: "doubao-seedance-2-0-mini", prompt: "A boat" },
    },
    {
      name: "prompt > 10000",
      input: { prompt: "a".repeat(10_001) },
    },
    {
      name: "frame mode with fixed ratio",
      input: { images: [{ url: "https://example.com/first.png" }], ratio: "16:9" },
    },
    {
      name: "duration < 4",
      input: { prompt: "A boat", duration: 3 },
    },
    {
      name: "duration > 30",
      input: { prompt: "A boat", duration: 31 },
    },
    {
      name: "edit with fixed duration",
      input: {
        omniReferenceTaskType: "edit",
        videos: [{ url: "https://example.com/ref.mp4" }],
        duration: 5,
      },
    },
    {
      name: "edit without video",
      input: { omniReferenceTaskType: "edit", prompt: "Edit", duration: -1 },
    },
    {
      name: "edit with fixed ratio",
      input: {
        omniReferenceTaskType: "edit",
        videos: [{ url: "https://example.com/ref.mp4" }],
        ratio: "16:9",
      },
    },
    {
      name: "extend without video",
      input: { omniReferenceTaskType: "extend", prompt: "Extend" },
    },
    {
      name: "extend with fixed ratio",
      input: {
        omniReferenceTaskType: "extend",
        videos: [{ url: "https://example.com/ref.mp4" }],
        ratio: "9:16",
      },
    },
  ])("rejects invalid Seedance 2.5 input: $name", async ({ input }) => {
    await expect(
      seedanceActionHandlers.submit_video_generation(input, {
        apiKey: "test-key",
        fetcher: (async () => {
          throw new Error("should not call upstream");
        }) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
