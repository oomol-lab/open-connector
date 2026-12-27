import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "haryai";
const videoLifecycle = {
  startActionId: `${service}.create_video_task`,
  statusActionId: `${service}.get_video_task`,
};
const draftLifecycle = {
  startActionId: `${service}.render_video_draft`,
  statusActionId: `${service}.get_video_task`,
};
const wanLifecycle = {
  startActionId: `${service}.create_wan_video_task`,
  statusActionId: `${service}.get_wan_video_task`,
};

function mediaUrl(description: string): JsonSchema {
  return s.string(description, { format: "uri", pattern: "^https://" });
}

const resolutionSchema = s.stringEnum("Output resolution. list_models shows which ones a model offers.", [
  "480p",
  "720p",
  "1080p",
]);
const ratioSchema = s.stringEnum("Output aspect ratio. adaptive follows the input media.", [
  "adaptive",
  "21:9",
  "16:9",
  "4:3",
  "1:1",
  "3:4",
  "9:16",
]);
const durationSchema = s.integer(
  "Clip length in whole seconds, within the range list_models shows for the model. -1 lets the model choose and holds the price of its longest clip until the task ends.",
  { minimum: -1, maximum: 45 },
);
const referenceTaskSchema = s.stringEnum(
  "What to do with a reference video: change it (edit, with a duration of -1) or continue it (extend). Use it with the adaptive ratio. Seedance only.",
  ["edit", "extend"],
);
const wanReferenceTaskSchema = s.stringEnum(
  "How to use the reference media: as references for a new clip (reference), or to change (edit, with a duration of -1) or continue (extend) a reference video. The model decides when left out. HappyWan only.",
  ["reference", "edit", "extend"],
);
const mediaProperties = {
  firstFrameUrl: mediaUrl("Public HTTPS URL of the image the clip starts from."),
  lastFrameUrl: mediaUrl("Public HTTPS URL of the image the clip ends on."),
  referenceImageUrls: s.array(
    "Reference images. Frames and references cannot be combined.",
    mediaUrl("Public HTTPS image URL."),
    { minItems: 1, maxItems: 50 },
  ),
  referenceVideoUrls: s.array("Reference videos.", mediaUrl("Public HTTPS video URL."), { minItems: 1, maxItems: 10 }),
  referenceAudioUrls: s.array("Reference audio clips.", mediaUrl("Public HTTPS audio URL."), {
    minItems: 1,
    maxItems: 10,
  }),
};
const mediaOptional = Object.keys(mediaProperties);
const framesWithReferences: JsonSchema = {
  anyOf: ["firstFrameUrl", "lastFrameUrl"].flatMap((frame) =>
    ["referenceImageUrls", "referenceVideoUrls", "referenceAudioUrls"].map((reference) => ({
      required: [frame, reference],
    })),
  ),
};

const taskIdSchema = s.nonWhitespaceString("The task id returned when the task was created.", { maxLength: 256 });

const createdTaskSchema = s.requiredObject("The accepted video task.", {
  taskId: s.nonEmptyString("The task id to poll with."),
});

const videoTaskSchema = s.looseRequiredObject(
  "A video task. Poll until status is succeeded or failed.",
  {
    id: s.nonEmptyString("The task id."),
    model: s.string("The model the task runs."),
    status: s.stringEnum("The task status. A cancelled or expired task is reported as failed.", [
      "queued",
      "running",
      "succeeded",
      "failed",
    ]),
    content: s.looseObject("The result, present once the task succeeded.", {
      video_url: s.string("URL of the video. It needs no API key and expires after 24 hours."),
      last_frame_url: s.string("URL of the last frame, when returnLastFrame was set. It expires after 24 hours."),
    }),
    error: s.looseObject("Why the task failed. A failed task is refunded.", {
      code: s.string("The error code."),
      message: s.string("A readable description of the failure."),
    }),
    usage: s.looseObject("The billing tokens of a finished Seedance task.", {
      completion_tokens: s.integer("Billed output tokens."),
      total_tokens: s.integer("Billed tokens in total."),
    }),
  },
  { optional: ["model", "content", "error", "usage"] },
);

const wanTaskSchema = s.looseRequiredObject(
  "A HappyWan or Wan task. Poll until task_status is SUCCEEDED, FAILED, CANCELED or UNKNOWN.",
  {
    task_id: s.nonEmptyString("The task id."),
    task_status: s.stringEnum("The task status. UNKNOWN means there is no such task.", [
      "PENDING",
      "RUNNING",
      "SUCCEEDED",
      "FAILED",
      "CANCELED",
      "UNKNOWN",
    ]),
    video_url: s.string("URL of the video once the task succeeded. It needs no API key and expires after 24 hours."),
    last_frame_url: s.string("URL of the last frame, when returnLastFrame was set."),
    code: s.string("The error code of a failed task, such as DataInspectionFailed for content moderation."),
    message: s.string("A readable description of the failure."),
  },
  { optional: ["task_id", "video_url", "last_frame_url", "code", "message"] },
);

export const haryaiActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description:
      "List the video and image generation models the connected HaryAI key can use, with their limits and prices. Read it before creating a task. Free to call.",
    inputSchema: s.object(
      "Input for listing HaryAI media models.",
      { type: s.stringEnum("Only list models that generate this kind of media.", ["video", "image"]) },
      { optional: ["type"] },
    ),
    outputSchema: s.requiredObject("The media models available to the key.", {
      models: s.array(
        "The models.",
        s.looseRequiredObject(
          "A video or image model.",
          {
            id: s.nonEmptyString("The model id the other actions take."),
            display_name: s.string("The model display name."),
            model_type: s.stringEnum("The media the model generates.", ["video", "image"]),
            owned_by: s.string("The company that made the model."),
            bestFor: s.string("What the model is suited to."),
            api: s.string(
              "For a video model, the action to use: ark means create_video_task, dashscope means create_wan_video_task.",
            ),
            resolutions: s.stringArray("Output resolutions of a video model."),
            sizes: s.stringArray("Output sizes of an image model."),
            seconds: s.looseObject("Shortest (min) and longest (max) clip of a video model."),
            draft: s.boolean("Whether a video model can render a 480p draft first."),
            references: s.looseObject("How many reference images, videos and audio clips the model takes."),
            price: s.looseObject("The price in USD with its unit."),
          },
          {
            optional: [
              "display_name",
              "owned_by",
              "bestFor",
              "api",
              "resolutions",
              "sizes",
              "seconds",
              "draft",
              "references",
              "price",
            ],
          },
        ),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "create_video_task",
    asyncLifecycle: videoLifecycle,
    followUpActions: [videoLifecycle.statusActionId],
    operationType: "write",
    description:
      "Start a Seedance or Kling video task from text, a first and last frame, or, on Seedance only, reference images, videos and audio, and return its id. The task is billed. If the outcome of a call is unknown, look for the task with list_video_tasks before creating it again.",
    inputSchema: s.object(
      "The video to create.",
      {
        model: s.nonEmptyString(
          "A video model id whose api is ark in list_models, such as doubao-seedance-2-5-260628.",
        ),
        prompt: s.nonEmptyString("What happens in the video, or how to change the reference media."),
        ...mediaProperties,
        duration: durationSchema,
        resolution: resolutionSchema,
        ratio: ratioSchema,
        generateAudio: s.boolean("Whether to generate sound with the video."),
        watermark: s.boolean("Whether to add a watermark."),
        draft: s.boolean(
          "Render a 480p draft to check first. Pass its task id to render_video_draft for the 1080p version. Only for models whose draft is true.",
        ),
        returnLastFrame: s.boolean("Also return the last frame as an image. Seedance only."),
        referenceTask: referenceTaskSchema,
        outputFormat: s.stringEnum("Container of the video file. Seedance only.", ["mp4", "mov"]),
      },
      {
        optional: [
          "prompt",
          ...mediaOptional,
          "resolution",
          "ratio",
          "generateAudio",
          "watermark",
          "draft",
          "returnLastFrame",
          "referenceTask",
          "outputFormat",
        ],
        anyOf: ["prompt", ...mediaOptional].map((field) => ({ required: [field] })),
        not: framesWithReferences,
      },
    ),
    outputSchema: createdTaskSchema,
  }),
  defineProviderAction(service, {
    name: "render_video_draft",
    asyncLifecycle: draftLifecycle,
    followUpActions: [draftLifecycle.statusActionId],
    operationType: "write",
    description:
      "Render a succeeded 480p draft at 1080p, keeping its prompt, media, duration and ratio, and return the id of the new task. The task is billed. If the outcome of a call is unknown, look for the task with list_video_tasks before creating it again.",
    inputSchema: s.requiredObject("The draft to render.", {
      model: s.nonEmptyString("The model id the draft was created with."),
      draftTaskId: taskIdSchema,
    }),
    outputSchema: createdTaskSchema,
  }),
  defineProviderAction(service, {
    name: "get_video_task",
    asyncLifecycle: videoLifecycle,
    operationType: "read",
    description: "Retrieve a Seedance or Kling video task with its status and, once it succeeded, the video URL.",
    inputSchema: s.requiredObject("Input for selecting a video task.", { taskId: taskIdSchema }),
    outputSchema: s.requiredObject("The current state of the task.", { task: videoTaskSchema }),
  }),
  defineProviderAction(service, {
    name: "list_video_tasks",
    operationType: "read",
    description: "List the account's Seedance and Kling video tasks of the last 7 days, newest first.",
    inputSchema: s.object(
      "Input for listing video tasks.",
      {
        status: s.stringEnum("Only list tasks with this status.", ["queued", "running", "succeeded", "failed"]),
        model: s.nonEmptyString("Only list tasks of this model id."),
        taskIds: s.array("Only list these tasks.", taskIdSchema, { minItems: 1, maxItems: 100 }),
        page: s.integer("Page number, from 1.", { minimum: 1, maximum: 500, default: 1 }),
        pageSize: s.integer("Tasks per page.", { minimum: 1, maximum: 500, default: 20 }),
      },
      { optional: ["status", "model", "taskIds", "page", "pageSize"] },
    ),
    outputSchema: s.requiredObject("The matching tasks.", {
      tasks: s.array("The tasks on this page.", videoTaskSchema),
      total: s.nonNegativeInteger("How many tasks match in all."),
    }),
  }),
  defineProviderAction(service, {
    name: "create_wan_video_task",
    asyncLifecycle: wanLifecycle,
    followUpActions: [wanLifecycle.statusActionId],
    operationType: "write",
    description:
      "Start a HappyWan or Wan 3.0 video task from text, a first and last frame, or reference media, and return its id. The task is billed, so do not repeat a call whose outcome is unknown without checking the account's usage first.",
    inputSchema: s.object(
      "The video to create.",
      {
        model: s.nonEmptyString(
          "A video model id whose api is dashscope in list_models, such as happywan or wan3.0-video.",
        ),
        prompt: s.nonEmptyString(
          'What happens in the video. Refer to media as "image 1", "video 1" or "audio 1", in the order given.',
        ),
        ...mediaProperties,
        duration: durationSchema,
        resolution: resolutionSchema,
        ratio: ratioSchema,
        generateAudio: s.boolean("Whether to generate sound with the video."),
        watermark: s.boolean("Whether to add a watermark."),
        returnLastFrame: s.boolean("Also return the last frame as an image. HappyWan only."),
        referenceTask: wanReferenceTaskSchema,
        outputFormat: s.stringEnum("Container of the video file. HappyWan only.", ["mp4", "mov"]),
        seed: s.integer("Random seed. Wan 3.0 only.", { minimum: 0, maximum: 2147483647 }),
        promptExtend: s.boolean("Let the model rewrite the prompt first. Wan 3.0 only."),
      },
      {
        optional: [
          ...mediaOptional,
          "resolution",
          "ratio",
          "generateAudio",
          "watermark",
          "returnLastFrame",
          "referenceTask",
          "outputFormat",
          "seed",
          "promptExtend",
        ],
        not: framesWithReferences,
      },
    ),
    outputSchema: createdTaskSchema,
  }),
  defineProviderAction(service, {
    name: "get_wan_video_task",
    asyncLifecycle: wanLifecycle,
    operationType: "read",
    description: "Retrieve a HappyWan or Wan 3.0 video task with its status and, once it succeeded, the video URL.",
    inputSchema: s.requiredObject("Input for selecting a video task.", { taskId: taskIdSchema }),
    outputSchema: s.requiredObject("The current state of the task.", { task: wanTaskSchema }),
  }),
  defineProviderAction(service, {
    name: "generate_image",
    operationType: "write",
    description:
      "Generate images from a prompt, or edit reference images, and wait for the result. Each image is billed. GPT-Image returns image bytes, which are saved to transit file storage.",
    inputSchema: s.object(
      "The image to generate.",
      {
        model: s.nonEmptyString("An image model id from list_models, such as gemini-nano-banana-3."),
        prompt: s.nonEmptyString("What to draw, or how to change the reference images."),
        referenceImageUrls: s.array(
          "Images to edit or follow, which HaryAI receives as uploads. At most 20 MiB each and 64 MiB together.",
          mediaUrl("Public HTTPS image URL."),
          { minItems: 1, maxItems: 16 },
        ),
        size: s.nonEmptyString(
          "Pixels as WIDTHxHEIGHT, such as 1536x1024. Seedream also takes the tiers 1K, 1.5K and 2K.",
        ),
        aspectRatio: s.nonEmptyString("Aspect ratio such as 16:9, instead of size. Nano Banana only."),
        imageSize: s.stringEnum("Size tier, instead of size. Nano Banana only.", ["1K", "2K", "4K"]),
        quality: s.stringEnum("Image quality. GPT-Image only.", ["low", "medium", "high"]),
        count: s.integer("How many images to generate. Nano Banana takes 1 only.", { minimum: 1, maximum: 10 }),
      },
      { optional: ["referenceImageUrls", "size", "aspectRatio", "imageSize", "quality", "count"] },
    ),
    outputSchema: s.requiredObject("The generated images.", {
      images: s.array(
        "The images.",
        s.requiredObject("A generated image.", {
          url: s.string("URL of the image. It is temporary: download the image within a day."),
        }),
      ),
    }),
  }),
];
