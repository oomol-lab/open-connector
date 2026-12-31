import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "flatkey";

const videoLifecycle = {
  startActionId: "flatkey.create_video",
  statusActionId: "flatkey.get_video",
};

const httpsFileUrlSchema = s.string("Public HTTPS address of a file, without embedded credentials.", {
  minLength: 10,
  maxLength: 2048,
  format: "uri",
  pattern: "^https://[^\\s/@?#]+(?:[/?#]\\S*)?$",
});

const videoTaskSchema = s.looseObject("Video task with its status and, once completed, the address of the file.", {
  id: s.string("Video task ID."),
  object: s.string("Object type (video)."),
  model: s.string("Video model ID."),
  status: s.string("Task status (queued, in_progress, completed, or failed)."),
  progress: s.integer("Progress from 0 to 100."),
  created_at: s.integer("Unix timestamp of the request."),
  completed_at: s.integer("Unix timestamp of the finished video."),
  metadata: s.looseObject("Result of a completed task.", {
    url: s.url("Download address of the video. It works without an API key, so treat it as private."),
  }),
  error: s.looseObject("Why the video failed. The reserved balance is refunded.", {
    message: s.string("Human-readable error message."),
    code: s.string("Error code."),
  }),
});

export const flatkeyActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description: "List the models that the API key can use, optionally only those of one type.",
    inputSchema: s.object("Optional filter.", {
      type: s.stringEnum("Return only models of this type.", ["video", "image", "text", "audio"]),
    }),
    outputSchema: s.object(
      "Available models.",
      {
        data: s.array(
          "Models.",
          s.looseObject("Model.", {
            id: s.string("Model ID to use in requests."),
            type: s.string("What the model makes (video, image, text, or audio)."),
          }),
        ),
      },
      { required: ["data"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "create_image",
    operationType: "write",
    description:
      "Create a paid image from a prompt, or edit, combine, and follow reference images. Waits for the finished image, which can take a few minutes, and returns its download address. If the call ends without an answer, the order may still have been accepted, so do not repeat it blindly.",
    inputSchema: s.object(
      "Image to generate.",
      {
        model: s.nonWhitespaceString(
          "Image model ID from list_models, for example gemini-nano-banana-3, gpt-image-2.6-flare, seedream-5-0, or grok-imagine-image-2.0.",
        ),
        prompt: s.nonWhitespaceString("What the image shows, or what to change in the reference images."),
        reference_image_urls: s.array(
          "Images to edit, combine, or follow in person, product, or style. Each model has its own limit.",
          httpsFileUrlSchema,
          { minItems: 1, maxItems: 14 },
        ),
        ratio: s.nonWhitespaceString("Aspect ratio, for example 1:1, 16:9, or 9:16. Only for Gemini and Grok models."),
        resolution: s.nonWhitespaceString(
          "Resolution that the model offers, for example 1K, 2K, or 4K. Only for Gemini and Grok models.",
        ),
        size: s.nonWhitespaceString(
          "Width and height in pixels, for example 1536x1024 for GPT Image and 2560x1440 for Seedream models. Seedream models also take 2K or 4K. Not accepted by Gemini and Grok models.",
        ),
        quality: s.stringEnum(
          "Quality of a GPT Image model, which also sets its price. Not accepted by other models.",
          ["low", "medium", "high"],
        ),
      },
      { required: ["model", "prompt"] },
    ),
    outputSchema: s.requiredObject("The finished image.", {
      images: s.array(
        "Generated images, normally one.",
        s.requiredObject("Image.", {
          url: s.url(
            "Download address of the image. It is temporary and works without an API key, so save the image and treat the address as private.",
          ),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "create_video",
    operationType: "write",
    description:
      "Start a paid video generation from a prompt, a first and last frame, or reference images and videos. Returns a task ID at once; the video itself takes minutes, so check get_video about every 15 seconds. If the call ends without an answer, the order may still have been accepted, so do not repeat it blindly.",
    followUpActions: ["flatkey.get_video"],
    asyncLifecycle: videoLifecycle,
    inputSchema: s.object(
      "Video to generate. Duration and resolution are required because they set the price.",
      {
        model: s.nonWhitespaceString(
          "Video model ID from list_models, for example seedance-2.0-mini, kling-4.0, wan3.0-video, or MiniMax-H3.",
        ),
        prompt: s.nonWhitespaceString("What happens in the video, what is said, and what is heard."),
        duration: s.integer(
          "Length in seconds. Each model has its own range, for example 4 to 15 for seedance-2.0-mini and 3 to 30 for kling-4.0.",
          { minimum: 1, maximum: 45 },
        ),
        resolution: s.nonWhitespaceString(
          "Resolution that the model offers, for example 480p, 720p, or 1080p. MiniMax-H3 uses 768P and 2K.",
        ),
        ratio: s.nonWhitespaceString(
          "Aspect ratio, for example 16:9, 9:16, or 1:1. Not accepted by Kling models; MiniMax-H3 needs it when no file is given.",
        ),
        generate_audio: s.boolean("Whether the video has sound. Not accepted by Kling models."),
        first_frame_url: s.describe(httpsFileUrlSchema, "Image that the video starts with."),
        last_frame_url: s.describe(
          httpsFileUrlSchema,
          "Image that the video ends with. Needs first_frame_url. Not accepted by Grok models.",
        ),
        reference_image_urls: s.array(
          "Images of a person, product, or style to keep. Not accepted by Kling models; Grok and MiniMax models take either frames or reference files.",
          httpsFileUrlSchema,
          { minItems: 1, maxItems: 50 },
        ),
        reference_video_urls: s.array(
          "MP4 or MOV clips to work from. Not accepted by Kling and Grok models.",
          httpsFileUrlSchema,
          { minItems: 1, maxItems: 10 },
        ),
      },
      {
        required: ["model", "prompt", "duration", "resolution"],
        dependentRequired: { last_frame_url: ["first_frame_url"] },
      },
    ),
    outputSchema: videoTaskSchema,
  }),
  defineProviderAction(service, {
    name: "get_video",
    operationType: "read",
    description: "Get the status of a video task and, once it is completed, the download address of the video.",
    asyncLifecycle: videoLifecycle,
    inputSchema: s.object(
      "Video task to look up.",
      {
        task_id: s.nonWhitespaceString("Task ID that create_video returned as id.", { maxLength: 256 }),
      },
      { required: ["task_id"] },
    ),
    outputSchema: videoTaskSchema,
  }),
  defineProviderAction(service, {
    name: "get_balance",
    operationType: "read",
    description: "Get the balance that is left on the account and what has been used, in US dollars.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.looseObject("Account balance.", {
      remaining: s.number("Balance left in USD."),
      used: s.number("Total used in USD."),
    }),
  }),
];
