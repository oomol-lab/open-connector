import type { ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { klingActions } from "./actions.ts";
import { executors } from "./executors.ts";

const submitAction = klingActions.find((item) => item.name === "submit_video_generation")!;

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "kling-test-key",
  values: { apiKey: "kling-test-key" },
  profile: { accountId: "kling:test", displayName: "Kling test", grantedScopes: [] },
  metadata: {},
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Kling 3 adaptive aspect ratio schema", () => {
  it("accepts adaptive with first_frame", () => {
    const input = {
      model: "kling-3.0",
      prompt: "Animate the first frame gently",
      aspectRatio: "adaptive",
      media: [{ role: "first_frame", url: "https://example.com/first.png" }],
    };

    expect(validateActionInput(submitAction, input).valid).toBe(true);
  });

  it("accepts adaptive with source_video on kling-3.0-omni", () => {
    const input = {
      model: "kling-3.0-omni",
      prompt: "Restyle the source video",
      aspectRatio: "adaptive",
      audioMode: "original",
      media: [{ role: "source_video", url: "https://example.com/source.mp4" }],
    };

    expect(validateActionInput(submitAction, input).valid).toBe(true);
  });

  it("rejects adaptive on text-only and reference-only inputs", () => {
    const t2vInput = {
      model: "kling-3.0",
      prompt: "Text only video",
      aspectRatio: "adaptive",
    };
    expect(validateActionInput(submitAction, t2vInput).valid).toBe(false);
    const refOnlyInput = {
      model: "kling-3.0-omni",
      prompt: "Reference only video",
      aspectRatio: "adaptive",
      media: [{ role: "reference_image", url: "https://example.com/ref.png" }],
    };
    expect(validateActionInput(submitAction, refOnlyInput).valid).toBe(false);
  });
});

describe("Kling 4.5 Preview", () => {
  it("validates 480p and 1080p video inputs and model constraints", () => {
    const t2vInput = {
      model: "kling-4.5-preview",
      prompt: "a".repeat(30_000),
      resolution: "480p",
      duration: 45,
      promptMode: "precision",
    };
    expect(validateActionInput(submitAction, t2vInput).valid).toBe(true);
    const i2vInput = {
      model: "kling-4.5-preview",
      prompt: "Animate from @start to @end",
      media: [
        { role: "first_frame", url: "https://example.com/first.png", referenceId: "start" },
        { role: "last_frame", url: "https://example.com/last.png", referenceId: "end" },
      ],
    };
    expect(validateActionInput(submitAction, i2vInput).valid).toBe(true);
    for (const invalid of [
      { resolution: "720p" },
      { resolution: "4k" },
      { duration: 46 },
      { audioMode: "original" },
      { dynamicRange: "hdr" },
      { media: [{ role: "last_frame", url: "https://example.com/last.png" }] },
      { media: [{ role: "middle_frame", url: "https://example.com/mid.png" }] },
      { media: [{ role: "reference_image", url: "https://example.com/ref.png" }] },
      { elements: [{ elementId: "123", referenceId: "actor" }] },
      { voices: [{ voiceId: "voice-1", referenceId: "voice" }] },
    ]) {
      const candidate = { model: "kling-4.5-preview", prompt: "A boat", ...invalid };
      expect(validateActionInput(submitAction, candidate).valid).toBe(false);
    }

    for (const model of ["kling-3.0", "kling-4.0", "kling-4.0-flash"]) {
      for (const invalid of [{ resolution: "480p" }, { promptMode: "precision" }]) {
        const candidate = { model, prompt: "A boat", ...invalid };
        expect(validateActionInput(submitAction, candidate).valid).toBe(false);
      }
    }
  });

  it("accepts a draft ID and watermark in the draft action schema", () => {
    const draftAction = klingActions.find((item) => item.name === "submit_draft_to_video")!;
    expect(validateActionInput(draftAction, { draftId: "draft-480-id", watermark: true }).valid).toBe(true);
  });

  it("queries a draft task by ID and returns its upgrade details", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      return Response.json({
        code: 0,
        message: "SUCCEED",
        data: [
          {
            id: "draft-480-task",
            status: "succeeded",
            create_time: 1000,
            update_time: 2000,
            outputs: [
              {
                type: "video",
                id: "draft-480-id",
                url: "https://cdn.example/draft.mp4",
                duration: 3,
                expires_at: 1797478921986,
              },
            ],
          },
        ],
      });
    });

    vi.stubGlobal("fetch", fetcher);
    const getResult = await executors["kling.get_video_generation"]!(
      { taskId: "draft-480-task" },
      { getCredential: async () => credential },
    );
    expect(String(fetcher.mock.calls[0]![0])).toBe("https://api-beijing.klingai.com/tasks?task_ids=draft-480-task");
    expect(getResult).toMatchObject({
      ok: true,
      output: {
        taskId: "draft-480-task",
        state: "succeeded",
        videoId: "draft-480-id",
        videoUrl: "https://cdn.example/draft.mp4",
        duration: 3,
        draftExpiresAt: 1797478921986,
      },
    });
  });
});
