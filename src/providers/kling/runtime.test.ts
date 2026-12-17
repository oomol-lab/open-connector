import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { klingActions } from "./actions.ts";
import { collectKlingSubmitInputIssues } from "./contract.ts";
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

async function executeSubmit(input: Record<string, unknown>) {
  const context: ExecutionContext = {
    getCredential: async (service) => {
      expect(service).toBe("kling");
      return credential;
    },
  };
  return executors["kling.submit_video_generation"]!(input, context);
}

function stubSubmitFetch() {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const text = typeof init?.body === "string" ? init.body : await new Request(_input, init).text();
    bodies.push(JSON.parse(text) as Record<string, unknown>);
    return Response.json({
      code: 0,
      message: "SUCCEED",
      request_id: "req-1",
      data: {
        id: "task-1",
        status: "submitted",
      },
    });
  });
  return bodies;
}

describe("Kling 3 adaptive aspect ratio", () => {
  it("accepts adaptive with first_frame and omits aspect_ratio upstream", async () => {
    const bodies = stubSubmitFetch();
    const input = {
      model: "kling-3.0",
      prompt: "Animate the first frame gently",
      aspectRatio: "adaptive",
      media: [{ role: "first_frame", url: "https://example.com/first.png" }],
    };

    expect(validateActionInput(submitAction, input).valid).toBe(true);
    const result = await executeSubmit(input);

    expect(result).toMatchObject({ ok: true });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.settings).not.toHaveProperty("aspect_ratio");
  });

  it("accepts adaptive with source_video on kling-3.0-omni and omits aspect_ratio upstream", async () => {
    const bodies = stubSubmitFetch();
    const input = {
      model: "kling-3.0-omni",
      prompt: "Restyle the source video",
      aspectRatio: "adaptive",
      audioMode: "original",
      media: [{ role: "source_video", url: "https://example.com/source.mp4" }],
    };

    expect(validateActionInput(submitAction, input).valid).toBe(true);
    const result = await executeSubmit(input);

    expect(result).toMatchObject({ ok: true });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.settings).not.toHaveProperty("aspect_ratio");
  });

  it("rejects adaptive on text-to-video and reference_image-only inputs in both schema and runtime", async () => {
    expect(
      collectKlingSubmitInputIssues({
        model: "kling-3.0",
        prompt: "Text only video",
        aspectRatio: "adaptive",
        media: [],
        resolution: "720p",
        audioMode: "off",
        watermark: false,
      }),
    ).not.toHaveLength(0);

    const t2vInput = {
      model: "kling-3.0",
      prompt: "Text only video",
      aspectRatio: "adaptive",
    };
    expect(validateActionInput(submitAction, t2vInput).valid).toBe(false);
    const t2vResult = await executeSubmit(t2vInput);
    expect(t2vResult).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });

    const refOnlyInput = {
      model: "kling-3.0-omni",
      prompt: "Reference only video",
      aspectRatio: "adaptive",
      media: [{ role: "reference_image", url: "https://example.com/ref.png" }],
    };
    expect(validateActionInput(submitAction, refOnlyInput).valid).toBe(false);
    const refOnlyResult = await executeSubmit(refOnlyInput);
    expect(refOnlyResult).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });
  });
});

async function executeKling(
  actionId: "kling.submit_draft_to_video" | "kling.get_video_generation",
  input: Record<string, unknown>,
) {
  const context: ExecutionContext = {
    getCredential: async (service) => {
      expect(service).toBe("kling");
      return credential;
    },
  };
  return executors[actionId]!(input, context);
}

describe("Kling 4.5 Preview", () => {
  it("submits 480p and 1080p T2V/I2V requests and validates model constraints", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const text = typeof init?.body === "string" ? init.body : await new Request(input, init).text();
      requests.push({ url: String(input), body: JSON.parse(text) as Record<string, unknown> });
      return Response.json({ code: 0, message: "SUCCEED", data: { id: "task-45" } });
    });

    const t2vInput = {
      model: "kling-4.5-preview",
      prompt: "a".repeat(30_000),
      resolution: "480p",
      duration: 45,
      promptMode: "precision",
    };
    expect(validateActionInput(submitAction, t2vInput).valid).toBe(true);
    expect(await executeSubmit(t2vInput)).toMatchObject({ ok: true, output: { taskId: "task-45" } });
    expect(requests[0]).toEqual({
      url: "https://api-beijing.klingai.com/text-to-video/kling-4.5-preview",
      body: {
        prompt: "a".repeat(30_000),
        settings: {
          resolution: "480p",
          aspect_ratio: "adaptive",
          duration: 45,
          prompt_mode: "precision",
        },
        options: { watermark_info: { enabled: false } },
      },
    });

    const i2vInput = {
      model: "kling-4.5-preview",
      prompt: "Animate from @start to @end",
      media: [
        { role: "first_frame", url: "https://example.com/first.png", referenceId: "start" },
        { role: "last_frame", url: "https://example.com/last.png", referenceId: "end" },
      ],
    };
    expect(validateActionInput(submitAction, i2vInput).valid).toBe(true);
    expect(await executeSubmit(i2vInput)).toMatchObject({ ok: true, output: { taskId: "task-45" } });
    expect(requests[1]).toEqual({
      url: "https://api-beijing.klingai.com/image-to-video/kling-4.5-preview",
      body: {
        contents: [
          { type: "prompt", text: "Animate from @start to @end" },
          { type: "first_frame", url: "https://example.com/first.png", id: "start" },
          { type: "last_frame", url: "https://example.com/last.png", id: "end" },
        ],
        settings: { resolution: "1080p" },
        options: { watermark_info: { enabled: false } },
      },
    });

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
      expect(await executeSubmit(candidate)).toMatchObject({
        ok: false,
        error: { code: "invalid_input", details: { status: 400 } },
      });
    }

    for (const model of ["kling-3.0", "kling-4.0", "kling-4.0-flash"]) {
      for (const invalid of [{ resolution: "480p" }, { promptMode: "precision" }]) {
        const candidate = { model, prompt: "A boat", ...invalid };
        expect(validateActionInput(submitAction, candidate).valid).toBe(false);
        expect(await executeSubmit(candidate)).toMatchObject({
          ok: false,
          error: { code: "invalid_input", details: { status: 400 } },
        });
      }
    }
  });

  it("executes submit_draft_to_video and returns videoId and draftExpiresAt from get_video_generation", async () => {
    let seenUrl = "";
    let seenBody: unknown;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      if (init?.method === "POST") {
        seenBody = JSON.parse(typeof init.body === "string" ? init.body : "{}");
        return Response.json({ code: 0, message: "SUCCEED", data: { id: "draft-1080-task" } });
      }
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

    const draftAction = klingActions.find((item) => item.name === "submit_draft_to_video")!;
    expect(validateActionInput(draftAction, { draftId: "draft-480-id", watermark: true }).valid).toBe(true);
    const submitResult = await executeKling("kling.submit_draft_to_video", {
      draftId: "draft-480-id",
      watermark: true,
    });
    expect(seenUrl).toBe("https://api-beijing.klingai.com/draft-to-video/kling-4.5-preview");
    expect(seenBody).toEqual({
      draft_id: "draft-480-id",
      settings: { resolution: "1080p" },
      options: { watermark_info: { enabled: true } },
    });
    expect(submitResult).toMatchObject({ ok: true, output: { taskId: "draft-1080-task" } });

    const getResult = await executeKling("kling.get_video_generation", { taskId: "draft-480-task" });
    expect(seenUrl).toBe("https://api-beijing.klingai.com/tasks?task_ids=draft-480-task");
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
