import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "ainestra";

const taskIdSchema = s.nonWhitespaceString("Asynchronous task identifier returned by the submission action.", {
  maxLength: 256,
});

const maxCostUsdSchema = s.number("Optional USD spending ceiling sent via the X-Max-Cost header.", {
  minimum: 0.01,
  maximum: 500,
});

const idempotencyKeySchema = s.nonWhitespaceString(
  "Optional caller-supplied Idempotency-Key header for safe retries; generated automatically when omitted.",
  { maxLength: 128 },
);

const asyncTaskOutputSchema = s.object(
  "Asynchronous media task envelope returned by Ainestra Cloud.",
  {
    id: s.string("Task identifier."),
    task_id: s.string("Alternate task identifier field when returned."),
    status: s.string("Current task status (for example queued, processing, succeeded, or failed)."),
    poll_url: s.string("Relative polling path when returned by the endpoint."),
  },
  { additionalProperties: true },
);

export const ainestraActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_video_models",
    operationType: "read",
    description: "List video generation models, capabilities, and supported aspect/duration options on Ainestra Cloud.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Video model catalog.",
      {
        data: s.array("Available video models.", s.looseObject("Video model descriptor.")),
      },
      { additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "estimate_video_cost",
    operationType: "read",
    description: "Run a zero-cost pre-flight video render cost estimate and parameter check before submitting a job.",
    inputSchema: s.object(
      "Video render parameters to estimate.",
      {
        model: s.nonWhitespaceString("Target video model ID (for example seedance-2.0-mini-720p or kling-v3-pro)."),
        duration: s.number("Clip duration in seconds.", { minimum: 1, maximum: 60 }),
        aspect_ratio: s.nonWhitespaceString("Output aspect ratio (for example 16:9, 9:16, or 1:1)."),
        resolution: s.nonWhitespaceString("Optional resolution tier (for example 720p or 1080p)."),
      },
      { required: ["model"] },
    ),
    outputSchema: s.looseObject("Estimated render cost and parameter validation result."),
  }),
  defineProviderAction(service, {
    name: "submit_video_generation",
    operationType: "write",
    description:
      "Submit an asynchronous text-to-video or image-to-video generation job on Ainestra Cloud with Idempotency-Key and optional X-Max-Cost protection.",
    followUpActions: ["ainestra.get_video_task"],
    asyncLifecycle: {
      startActionId: "ainestra.submit_video_generation",
      statusActionId: "ainestra.get_video_task",
    },
    inputSchema: s.object(
      "Asynchronous video generation request.",
      {
        model: s.nonWhitespaceString(
          "Video model ID (for example seedance-2.0-mini-720p, kling-v3-pro, or minimax-h3-O).",
        ),
        prompt: s.nonWhitespaceString("Scene, subject, camera movement, and lighting prompt."),
        duration: s.number("Target clip duration in seconds.", { minimum: 1, maximum: 60, default: 5 }),
        aspect_ratio: s.nonWhitespaceString("Output aspect ratio (for example 16:9, 9:16, or 1:1).", {
          default: "16:9",
        }),
        image_url: s.nonWhitespaceString("Optional public HTTPS reference image URL for image-to-video conditioning.", {
          format: "uri",
        }),
        max_cost_usd: maxCostUsdSchema,
        idempotency_key: idempotencyKeySchema,
      },
      { required: ["model", "prompt"] },
    ),
    outputSchema: asyncTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_video_task",
    operationType: "read",
    description:
      "Retrieve the current status and completed video output URL for a submitted Ainestra Cloud video task.",
    asyncLifecycle: {
      startActionId: "ainestra.submit_video_generation",
      statusActionId: "ainestra.get_video_task",
    },
    inputSchema: s.object("Video task lookup.", { task_id: taskIdSchema }, { required: ["task_id"] }),
    outputSchema: asyncTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "submit_image_generation",
    operationType: "write",
    description:
      "Submit an asynchronous high-resolution image generation job on Ainestra Cloud with Idempotency-Key and optional X-Max-Cost protection.",
    followUpActions: ["ainestra.get_image_task"],
    asyncLifecycle: {
      startActionId: "ainestra.submit_image_generation",
      statusActionId: "ainestra.get_image_task",
    },
    inputSchema: s.object(
      "Asynchronous image generation request.",
      {
        model: s.nonWhitespaceString("Image model ID (for example gpt-image-2.6-sunburst or seedream-5.5)."),
        prompt: s.nonWhitespaceString("Visual description prompt for the image."),
        size: s.nonWhitespaceString("Output resolution (for example 1024x1024 or 2048x2048).", {
          default: "2048x2048",
        }),
        response_format: s.stringEnum("Delivery format for the generated image.", ["url", "b64_json"], {
          default: "url",
        }),
        max_cost_usd: maxCostUsdSchema,
        idempotency_key: idempotencyKeySchema,
      },
      { required: ["model", "prompt"] },
    ),
    outputSchema: asyncTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_image_task",
    operationType: "read",
    description: "Retrieve the current status and generated image assets for a submitted Ainestra Cloud image task.",
    asyncLifecycle: {
      startActionId: "ainestra.submit_image_generation",
      statusActionId: "ainestra.get_image_task",
    },
    inputSchema: s.object("Image task lookup.", { task_id: taskIdSchema }, { required: ["task_id"] }),
    outputSchema: asyncTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "submit_music_generation",
    operationType: "write",
    description:
      "Submit an asynchronous song or instrumental music generation job on Ainestra Cloud with Idempotency-Key and optional X-Max-Cost protection.",
    followUpActions: ["ainestra.get_music_task"],
    asyncLifecycle: {
      startActionId: "ainestra.submit_music_generation",
      statusActionId: "ainestra.get_music_task",
    },
    inputSchema: s.object(
      "Asynchronous music generation request.",
      {
        model: s.nonWhitespaceString("Music model ID (for example suno-v6 or flowmusic-v1)."),
        prompt: s.nonWhitespaceString("Lyrics or musical style and mood description."),
        make_instrumental: s.boolean("Generate an instrumental track without vocals."),
        tags: s.nonWhitespaceString("Optional comma-separated genre, tempo, and mood tags."),
        title: s.nonWhitespaceString("Optional track title."),
        max_cost_usd: maxCostUsdSchema,
        idempotency_key: idempotencyKeySchema,
      },
      { required: ["model", "prompt"] },
    ),
    outputSchema: asyncTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_music_task",
    operationType: "read",
    description: "Retrieve the current status and generated audio tracks for a submitted Ainestra Cloud music task.",
    asyncLifecycle: {
      startActionId: "ainestra.submit_music_generation",
      statusActionId: "ainestra.get_music_task",
    },
    inputSchema: s.object("Music task lookup.", { task_id: taskIdSchema }, { required: ["task_id"] }),
    outputSchema: asyncTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "submit_3d_generation",
    operationType: "write",
    description:
      "Submit an asynchronous text-to-3D or image-to-3D mesh generation job on Ainestra Cloud with Idempotency-Key and optional X-Max-Cost protection.",
    followUpActions: ["ainestra.get_3d_task"],
    asyncLifecycle: {
      startActionId: "ainestra.submit_3d_generation",
      statusActionId: "ainestra.get_3d_task",
    },
    inputSchema: s.object(
      "Asynchronous 3D mesh generation request. Provide prompt, image_url, or both.",
      {
        model: s.nonWhitespaceString(
          "3D generation model ID (for example tripo-h-v3.1-text-to-3d or tripo-p-p2-text-to-3d).",
        ),
        prompt: s.nonWhitespaceString("Text description of the 3D object for text-to-3D generation."),
        image_url: s.nonWhitespaceString("Public HTTPS reference image URL for image-to-3D reconstruction.", {
          format: "uri",
        }),
        max_cost_usd: maxCostUsdSchema,
        idempotency_key: idempotencyKeySchema,
      },
      { required: ["model"] },
    ),
    outputSchema: asyncTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_3d_task",
    operationType: "read",
    description: "Retrieve the current status and generated 3D mesh URLs for a submitted Ainestra Cloud 3D task.",
    asyncLifecycle: {
      startActionId: "ainestra.submit_3d_generation",
      statusActionId: "ainestra.get_3d_task",
    },
    inputSchema: s.object("3D task lookup.", { task_id: taskIdSchema }, { required: ["task_id"] }),
    outputSchema: asyncTaskOutputSchema,
  }),
];
