import { describe, expect, it } from "vitest";
import { linkfoxAiHandlers } from "./runtime.ts";

function jsonContext(payload: Record<string, unknown>, status = 200) {
  return {
    apiKey: "test-key",
    fetcher: (async () => Response.json(payload, { status })) as typeof fetch,
  };
}

describe("LinkFox AI error classification", () => {
  it.each([
    "ERR_FILED_VALIDATE",
    "ERR_VALIDATE_FAIL",
    "ERR_VIDEO_IMAGE_DIMENSION_INVALID",
    "ERR_VIDEO_IMAGE_ASPECT_RATIO",
    "ERR_VIDEO_IMAGE_SIZE_INVALID",
    "ERR_VIDEO_VIDEO_DURATION_INVALID",
    "ERR_VIDEO_AUDIO_DURATION_INVALID",
    "ERR_VIDEO_MEDIA_METADATA_INCOMPLETE",
  ])("maps %s to 400 invalid_input", async (msgKey) => {
    await expect(
      linkfoxAiHandlers.submit_video_generation(
        { model: "minimax-h3-lite", prompt: "x" },
        jsonContext({ code: 40001, msgKey }),
      ),
    ).rejects.toMatchObject({
      code: "invalid_input",
      status: 400,
      details: { upstreamErrorCode: msgKey },
    });
  });

  it("maps ERR_VIDEO_VIDEO_DURATION_INVALID to 400 invalid_input with diagnostics", async () => {
    const payload = {
      code: 500,
      msgKey: "ERR_VIDEO_VIDEO_DURATION_INVALID",
      msg: "输入视频时长不符合当前模型要求（4.0～30.2），请调整后重试。",
      traceId: "f1c2663d358b71be72ff123ab26cf7f5",
    };
    const error = await linkfoxAiHandlers
      .submit_video_editing(
        {
          sourceVideoUrl: "https://cdn.example/clip.mp4",
          model: "doubao-seedance-2-5",
          prompt: "Edit",
        },
        jsonContext(payload),
      )
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "invalid_input",
      status: 400,
      details: { ...payload, upstreamErrorCode: "ERR_VIDEO_VIDEO_DURATION_INVALID" },
    });
    expect(error).toBeInstanceOf(Error);
    if (error instanceof Error) {
      expect(error.message).toContain("ERR_VIDEO_VIDEO_DURATION_INVALID");
      expect(error.message).toContain("输入视频时长不符合当前模型要求");
    }
  });

  it("maps ERR_VIDEO_MEDIA_PROBE_TIMEOUT to retryable 504 provider_error", async () => {
    const payload = {
      code: 500,
      msgKey: "ERR_VIDEO_MEDIA_PROBE_TIMEOUT",
      msg: "读取参考素材超时，请稍后重试。",
      traceId: "b5abbd35d16029ebeff5cf64bf982182",
    };
    const error = await linkfoxAiHandlers
      .submit_video_generation({ model: "minimax-h3-lite", prompt: "x" }, jsonContext(payload))
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "provider_error",
      status: 504,
      details: { ...payload, upstreamErrorCode: "ERR_VIDEO_MEDIA_PROBE_TIMEOUT" },
    });
    expect(error).toBeInstanceOf(Error);
    if (error instanceof Error) {
      expect(error.message).toContain("ERR_VIDEO_MEDIA_PROBE_TIMEOUT");
      expect(error.message).toContain("读取参考素材超时");
    }
  });
});
