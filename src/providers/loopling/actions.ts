import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "loopling";
const videoLifecycle = {
  startActionId: "loopling.create_video",
  statusActionId: "loopling.get_video",
  cancelActionId: "loopling.cancel_video",
};

const videoIdInput = s.requiredObject("The video to select.", {
  id: s.nonEmptyString("The video id returned by create_video, such as vgen_01J9X6K3M8Q2."),
});

const videoOutput = s.requiredObject("The video as it is now.", {
  generation: s.looseRequiredObject(
    "A video generation in the shape of the loopling API.",
    {
      id: s.nonEmptyString("The video id used with get_video and cancel_video."),
      status: s.string("queued, running, succeeded, failed or cancelled. The last three are final."),
      model: s.string("The model id."),
      progress: s.integer("Progress from 0 to 100 while the video is queued or running, when reported."),
      estimated_seconds: s.integer("How long a video like this one usually takes, in seconds."),
      deadline_at: s.string(
        "While the video is queued or running, the latest time it ends by itself. It can move later.",
      ),
      video: s.looseObject("The finished file, once the status is succeeded.", {
        url: s.string("A signed link to the file. It needs no API key."),
        expires_at: s.string("When the link stops working. get_video returns a fresh one."),
      }),
      usd_payg_reserved: s.number("The USD held for the video, the most it can cost."),
      usd_payg_charged: s.number("The USD charged. Present only once the status is final; 0 for a failed video."),
      error: s.looseObject("Why the video failed.", {
        code: s.string("A stable error code."),
        message: s.string("A readable description of the failure."),
        retryable: s.boolean("Whether the same request can succeed when it is sent again."),
      }),
    },
    {
      optional: [
        "model",
        "progress",
        "estimated_seconds",
        "deadline_at",
        "video",
        "usd_payg_reserved",
        "usd_payg_charged",
        "error",
      ],
    },
  ),
});

export const looplingActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_balance",
    operationType: "read",
    description: "Retrieve the USD balance behind the connected loopling API key and the spending limit of the key.",
    inputSchema: s.object("No input parameters are required.", {}),
    outputSchema: s.requiredObject("The balance, in USD.", {
      balanceUsd: s.number("The balance available for new videos."),
      keyLimitUsd: s.nullable(s.number("The spending limit of the key, or null when it has none.")),
      keyChargedUsd: s.number("What the key has charged so far. It counts against the spending limit."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description:
      "List the loopling video models that take requests now, with the resolutions, aspect ratios, durations and frame images each one accepts. Free to call.",
    inputSchema: s.object("No input parameters are required.", {}),
    outputSchema: s.requiredObject("The available video models.", {
      models: s.array(
        "The available video models.",
        s.requiredObject("A video model and what it accepts.", {
          id: s.nonEmptyString("The model id used with create_video."),
          name: s.string("The model display name."),
          resolutions: s.stringArray("The resolutions available now."),
          aspectRatios: s.stringArray("The aspect ratios the model accepts."),
          minDuration: s.integer("The shortest duration in seconds."),
          maxDuration: s.integer("The longest duration in seconds."),
          firstFrame: s.boolean("Whether the model accepts firstFrameUrl."),
          lastFrame: s.boolean("Whether the model accepts lastFrameUrl."),
          soundAlways: s.boolean("Whether every video has sound, so generateAudio cannot be false."),
          usdPerSecond: s.record(s.number("USD per second."), {
            description: "The standard price per second of video, by resolution.",
          }),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "upload_image",
    operationType: "write",
    description:
      "Upload a local image to loopling and return a file id for firstFrameUrl or lastFrameUrl of create_video. Images on a public URL need no upload. Upload one image at a time.",
    followUpActions: ["loopling.create_video"],
    inputSchema: s.requiredObject("The image to upload.", {
      file: s.transitFile("The image to upload, up to 20 MiB."),
    }),
    outputSchema: s.requiredObject("The uploaded image.", {
      file: s.looseRequiredObject("The file as loopling keeps it.", {
        id: s.nonEmptyString("The file id, such as file_0b7c6f1e2d4a4e8b9c3f5a1d7e2b8c40."),
      }),
    }),
  }),
  defineProviderAction(service, {
    name: "create_video",
    operationType: "write",
    description:
      "Start a loopling video from a text prompt, or from a first frame image and a prompt, and return it queued. The video is billed. Poll get_video with its id until the status is final, every 5 seconds or slower, and no more often than a tenth of estimated_seconds when the video carries it. Keep polling until a minute past deadline_at: a video that is no longer polled is still made and charged. Each request is tagged with the client name open-connector.",
    followUpActions: ["loopling.get_video"],
    asyncLifecycle: videoLifecycle,
    inputSchema: s.object(
      "The video to create.",
      {
        model: s.nonEmptyString("A model id from list_models, such as seedance-2.5, kling-4.5 or happywan."),
        prompt: s.nonEmptyString("What happens in the video: subject, action, camera and sound."),
        duration: s.positiveInteger("The length in whole seconds, within the range list_models gives for the model."),
        resolution: s.nonEmptyString(
          "A resolution list_models gives for the model, such as 720p. When omitted, the model's default applies.",
        ),
        aspectRatio: s.nonEmptyString(
          "An aspect ratio list_models gives for the model, such as 16:9 or 9:16. When omitted, the model's default applies.",
        ),
        generateAudio: s.boolean("Whether the video has sound. Sound is on when omitted."),
        seed: s.integer(
          "The same request with the same seed returns the same video. A random one is used when omitted.",
          {
            minimum: -1,
            maximum: 2147483647,
          },
        ),
        firstFrameUrl: s.nonEmptyString("The image the video opens on: a public URL, or a file id from upload_image."),
        lastFrameUrl: s.nonEmptyString(
          "The image the video ends on: a public URL, or a file id from upload_image. Requires firstFrameUrl.",
        ),
        idempotencyKey: s.string(
          "A key that makes the request safe to repeat: the same key with the same input returns the same video, even one that failed, so use a new key to try again after a failure. When omitted, a random key is used, and an error with an unknown outcome names it. Pass your own key if you may cancel the call, because a cancelled call names none.",
          { pattern: "^[A-Za-z0-9._:-]{1,128}$" },
        ),
      },
      { required: ["model", "prompt", "duration"], dependentRequired: { lastFrameUrl: ["firstFrameUrl"] } },
    ),
    outputSchema: videoOutput,
  }),
  defineProviderAction(service, {
    name: "get_video",
    operationType: "read",
    description:
      "Retrieve a loopling video with its status and progress and, once it succeeded, a link to the file and what it cost. Download the link without an Authorization header.",
    asyncLifecycle: videoLifecycle,
    inputSchema: videoIdInput,
    outputSchema: videoOutput,
  }),
  defineProviderAction(service, {
    name: "cancel_video",
    operationType: "destructive",
    description:
      "Cancel a loopling video that is still waiting, at no charge. Once rendering has started, loopling refuses the cancellation and the video runs on.",
    asyncLifecycle: videoLifecycle,
    inputSchema: videoIdInput,
    outputSchema: videoOutput,
  }),
];
