import { describe, expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { wanxActions } from "./actions.ts";
import { buildVideoBody, normalizeVideoTask } from "./runtime.ts";

const submitVideoAction = wanxActions.find((item) => item.name === "submit_video_generation")!;

describe("Wanx video runtime", () => {
  it("normalizes usage.SR resolutions to uppercase", () => {
    expect(
      normalizeVideoTask(
        {
          output: { task_id: "t1", task_status: "SUCCEEDED", video_url: "https://example.com/v.mp4" },
          usage: { SR: 480 },
        },
        "t1",
      ),
    ).toMatchObject({ resolution: "480P" });

    expect(
      normalizeVideoTask(
        {
          output: { task_id: "t2", task_status: "SUCCEEDED", video_url: "https://example.com/v.mp4" },
          usage: { SR: "720p" },
        },
        "t2",
      ),
    ).toMatchObject({ resolution: "720P" });

    expect(
      normalizeVideoTask(
        {
          output: { task_id: "t3", task_status: "SUCCEEDED", video_url: "https://example.com/v.mp4" },
          usage: { SR: "1080p" },
        },
        "t3",
      ),
    ).toMatchObject({ resolution: "1080P" });
  });

  it("allows duration -1, 2, and 30 in schema and up to 10 reference images", () => {
    for (const duration of [-1, 2, 30]) {
      expect(validateActionInput(submitVideoAction, { prompt: "Valid duration", duration }).valid).toBe(true);
    }

    const media = Array.from({ length: 10 }, (_, i) => ({
      type: "reference_image",
      url: `https://example.com/ref-${i}.png`,
    }));

    const body = buildVideoBody({
      model: "wan3.0-video",
      prompt: "Combine all references",
      duration: -1,
      media,
    });

    expect(body).toMatchObject({
      model: "wan3.0-video",
      parameters: { duration: -1 },
    });
  });

  it("rejects out-of-range duration in schema and runtime plus invalid media combinations", () => {
    for (const invalidDuration of [0, 1, 31]) {
      expect(validateActionInput(submitVideoAction, { prompt: "Test duration", duration: invalidDuration }).valid).toBe(
        false,
      );
      expect(() =>
        buildVideoBody({
          model: "wan3.0-video",
          prompt: "Test duration",
          duration: invalidDuration,
        }),
      ).toThrow();
    }

    const tooManyRefs = Array.from({ length: 11 }, (_, i) => ({
      type: "reference_image",
      url: `https://example.com/ref-${i}.png`,
    }));
    expect(() =>
      buildVideoBody({
        model: "wan3.0-video",
        prompt: "Too many refs",
        media: tooManyRefs,
      }),
    ).toThrow();

    expect(() =>
      buildVideoBody({
        model: "wan3.0-video",
        prompt: "Orphan last frame",
        media: [{ type: "last_frame", url: "https://example.com/last.png" }],
      }),
    ).toThrow();

    expect(() =>
      buildVideoBody({
        model: "wan3.0-video",
        prompt: "Mixed frame and ref",
        media: [
          { type: "first_frame", url: "https://example.com/first.png" },
          { type: "reference_image", url: "https://example.com/ref.png" },
        ],
      }),
    ).toThrow();

    expect(() =>
      buildVideoBody({
        model: "wan3.0-video",
        prompt: "File input with promptExtend false",
        promptExtend: false,
        media: [{ type: "file", url: "https://example.com/doc.mp4" }],
      }),
    ).toThrow();
  });
});
