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
  "Optional caller-supplied Idempotency-Key header. Reuse the same key across retries of an identical payload to prevent duplicate paid submissions.",
  { maxLength: 128 },
);

const httpsImageUrlSchema = s.string("Public HTTPS reference image URL without embedded credentials.", {
  minLength: 10,
  maxLength: 2048,
  format: "uri",
  pattern: "^https://[^\\s/@?#]+(?:[/?#]\\S*)?$",
});

const taskErrorSchema = s.looseObject("Error details when a task fails.", {
  code: s.string("Provider error code."),
  message: s.string("Human-readable error message."),
});

const mediaOutputArtifactSchema = s.looseObject("Generated media output artifact.", {
  index: s.nonNegativeInteger("Zero-based output artifact index."),
  role: s.string("Artifact role (for example primary, cover, or render_preview)."),
  name: s.string("Artifact name."),
  format: s.string("File format (for example mp3, glb, or webp)."),
  mime_type: s.string("Artifact MIME type."),
  size_bytes: s.nonNegativeInteger("Artifact size in bytes."),
  url: s.url("Temporary signed CDN download URL."),
});

const mediaTaskUsageSchema = s.looseObject("Task billing hold and settlement summary.", {
  currency: s.string("Billing currency code (USD)."),
  billing_state: s.string("Billing state (held, settled, refunded, or manual_review)."),
  held_amount: s.number("Pre-authorized hold amount in USD."),
  actual_amount: s.number("Final settled charge in USD."),
});

const videoTaskOutputSchema = s.looseObject("Asynchronous video task status and output.", {
  id: s.string("Video task identifier (vid_*)."),
  object: s.string("Object type (video)."),
  model: s.string("Canonical video model ID."),
  status: s.string(
    "Current task status (submitting, queued, in_progress, completed, failed, cancelled, expired, or ambiguous).",
  ),
  progress: s.number("Completion percentage (0-100)."),
  video_url: s.url("Temporary signed CDN download URL when completed."),
  content_url: s.string("Relative authenticated download path (/v1/videos/{id}/content)."),
  duration: s.number("Generated clip duration in seconds."),
  media_state: s.string("Media availability state (none, ingesting, ready, fallback_gateway, or expired)."),
  expires_at: s.integer("Unix timestamp when temporary cloud media expires."),
  billing_state: s.string("Billing state (held, settled, refunded, or manual_review)."),
  held_amount: s.number("Pre-authorized hold amount in USD."),
  actual_amount: s.number("Final settled charge in USD."),
  error: taskErrorSchema,
});

const imageTaskOutputSchema = s.looseObject("Asynchronous image task status and output.", {
  id: s.string("Image task identifier (imgtask_*)."),
  task_id: s.string("Task identifier alias returned alongside id."),
  object: s.string("Object type (image.task)."),
  status: s.string("Current task status (processing, completed, or failed)."),
  http_status: s.integer("HTTP status of the completed generation."),
  image_url: s.url("Temporary keyless direct URL for the first generated image when completed."),
  poll_url: s.string("Relative polling path (/v1/images/tasks/{task_id})."),
  expires_at: s.integer("Unix timestamp when temporary hosted images expire."),
  result: s.looseObject("Completed image generation result payload.", {
    data: s.array(
      "Generated image entries.",
      s.looseObject("Generated image item.", {
        url: s.url("Temporary keyless direct image URL."),
      }),
    ),
    usage: s.looseObject("Token usage summary."),
  }),
  error: taskErrorSchema,
});

const mediaTaskOutputSchema = s.looseObject("Asynchronous music or 3D task status and outputs.", {
  id: s.string("Task identifier (mus_* or m3d_*)."),
  object: s.string("Object type (music.task or threed.task)."),
  domain: s.string("Media domain (music or threed)."),
  action: s.string("Task action (for example generate)."),
  model: s.string("Canonical model ID."),
  status: s.string("Current task status (submitting, queued, in_progress, completed, failed, cancelled, or expired)."),
  progress: s.number("Completion percentage (0-100)."),
  media_state: s.string("Media availability state (none, ingesting, ready, fallback_gateway, or expired)."),
  media_expires_at: s.integer("Unix timestamp when temporary cloud artifacts expire."),
  outputs: s.array("Generated output artifacts.", mediaOutputArtifactSchema),
  usage: mediaTaskUsageSchema,
  error: taskErrorSchema,
});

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
        seconds: s.integer("Clip duration in seconds.", { minimum: 1, maximum: 60 }),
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
      "Submit an asynchronous text-to-video or image-to-video generation job on Ainestra Cloud with optional X-Max-Cost caps and caller-supplied Idempotency-Key replay protection.",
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
        seconds: s.integer("Target clip duration in seconds.", { minimum: 1, maximum: 60, default: 5 }),
        aspect_ratio: s.nonWhitespaceString("Output aspect ratio (for example 16:9, 9:16, or 1:1).", {
          default: "16:9",
        }),
        resolution: s.nonWhitespaceString("Optional resolution tier (for example 720p or 1080p)."),
        image_url: s.describe(
          httpsImageUrlSchema,
          "Optional public HTTPS first-frame reference image URL for image-to-video conditioning.",
        ),
        max_cost_usd: maxCostUsdSchema,
        idempotency_key: idempotencyKeySchema,
      },
      { required: ["model", "prompt"] },
    ),
    outputSchema: videoTaskOutputSchema,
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
    outputSchema: videoTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "submit_image_generation",
    operationType: "write",
    description:
      "Submit an asynchronous high-resolution image generation job on Ainestra Cloud (returns temporary direct image URLs) with optional X-Max-Cost caps and caller-supplied Idempotency-Key.",
    followUpActions: ["ainestra.get_image_task"],
    asyncLifecycle: {
      startActionId: "ainestra.submit_image_generation",
      statusActionId: "ainestra.get_image_task",
    },
    inputSchema: s.object(
      "Asynchronous image generation request. Completed tasks return temporary keyless image URLs.",
      {
        model: s.nonWhitespaceString("Image model ID (for example gpt-image-2.6-sunburst or seedream-5.5)."),
        prompt: s.nonWhitespaceString("Visual description prompt for the image."),
        size: s.nonWhitespaceString("Output resolution (for example 1024x1024 or 2048x2048).", {
          default: "2048x2048",
        }),
        n: s.integer("Optional number of images to generate.", { minimum: 1, maximum: 4 }),
        max_cost_usd: maxCostUsdSchema,
        idempotency_key: idempotencyKeySchema,
      },
      { required: ["model", "prompt"] },
    ),
    outputSchema: imageTaskOutputSchema,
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
    outputSchema: imageTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "submit_music_generation",
    operationType: "write",
    description:
      "Submit an asynchronous song or instrumental music generation job on Ainestra Cloud with optional X-Max-Cost caps and caller-supplied Idempotency-Key replay protection.",
    followUpActions: ["ainestra.get_music_task"],
    asyncLifecycle: {
      startActionId: "ainestra.submit_music_generation",
      statusActionId: "ainestra.get_music_task",
    },
    inputSchema: s.object(
      "Asynchronous music generation request.",
      {
        model: s.nonWhitespaceString("Music model ID (for example suno-v6 or flowmusic-v1)."),
        prompt: s.nonWhitespaceString("Mood, arrangement, or vocal inspiration prompt."),
        instrumental: s.boolean("Set true to generate an instrumental-only track without vocals."),
        style: s.nonWhitespaceString("Optional genre, vocal, tempo, and mood style description."),
        title: s.nonWhitespaceString("Optional track title."),
        max_cost_usd: maxCostUsdSchema,
        idempotency_key: idempotencyKeySchema,
      },
      { required: ["model", "prompt"] },
    ),
    outputSchema: mediaTaskOutputSchema,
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
    outputSchema: mediaTaskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "submit_3d_generation",
    operationType: "write",
    description:
      "Submit an asynchronous text-to-3D or image-to-3D mesh generation job on Ainestra Cloud with optional X-Max-Cost caps and caller-supplied Idempotency-Key replay protection.",
    followUpActions: ["ainestra.get_3d_task"],
    asyncLifecycle: {
      startActionId: "ainestra.submit_3d_generation",
      statusActionId: "ainestra.get_3d_task",
    },
    inputSchema: s.requireAnyProperty(
      s.object(
        "Asynchronous 3D mesh generation request. Provide prompt (text-to-3D), images (image-to-3D), or both.",
        {
          model: s.nonWhitespaceString(
            "3D generation model ID (for example tripo-h-v3.1-text-to-3d for text-to-3D or tripo-h-v3.1-image-to-3d for image-to-3D).",
          ),
          prompt: s.nonWhitespaceString("Text description of the 3D object for text-to-3D generation."),
          images: s.array(
            "Public HTTPS reference image URLs for image-to-3D reconstruction (use an image-to-3D model such as tripo-h-v3.1-image-to-3d).",
            httpsImageUrlSchema,
            { minItems: 1, maxItems: 8 },
          ),
          max_cost_usd: maxCostUsdSchema,
          idempotency_key: idempotencyKeySchema,
        },
        { required: ["model"] },
      ),
      ["prompt", "images"],
    ),
    outputSchema: mediaTaskOutputSchema,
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
    outputSchema: mediaTaskOutputSchema,
  }),
];
