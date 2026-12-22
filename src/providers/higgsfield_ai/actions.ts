import type { ProviderActionDefinition } from "../../core/provider-definition.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "higgsfield_ai";

const requestStatusValues = ["queued", "in_progress", "nsfw", "failed", "completed", "canceled"];
const soulStyleModelVersionValues = ["v1", "v2"];
const customReferenceModelVersionValues = ["v1", "v2", "cinema"];
const customReferenceStatusValues = ["not_ready", "queued", "in_progress", "completed", "failed"];

const modelIdSchema = s.nonEmptyString("The Higgsfield model identifier to call.");
const requestIdSchema = s.nonEmptyString("The Higgsfield request identifier returned by submit.");
const referenceIdSchema = s.nonEmptyString("The Higgsfield custom reference (Soul ID) identifier.");
const idempotencyKeySchema = s.nonEmptyString(
  "Optional idempotency key (1-255 visible ASCII characters) sent in the Idempotency-Key header to safely deduplicate retries.",
  { maxLength: 255 },
);
const webhookUrlSchema = s.url("The public webhook URL that Higgsfield should notify.");
const argumentsSchema = s.looseObject("Additional model-specific Higgsfield request arguments.");

const imageResultSchema = s.actionOutput({ url: s.url("The generated image URL.") }, "One generated image result.");
const videoResultSchema = s.actionOutput({ url: s.url("The generated video URL.") }, "The generated video result.");
const audioResultSchema = s.actionOutput({ url: s.url("The generated audio URL.") }, "One generated audio result.");

const motionInputSchema = s.object(
  {
    id: s.nonEmptyString("The Higgsfield camera motion preset identifier from list_motions."),
    strength: s.number("The motion strength weight between 0 and 1.", { minimum: 0, maximum: 1 }),
  },
  {
    required: ["id"],
    description: "A camera motion preset entry to apply during video generation.",
  },
);

const generationOutputSchema = s.actionOutput(
  {
    status: s.stringEnum("The current Higgsfield request status.", requestStatusValues),
    requestId: requestIdSchema,
    statusUrl: s.nullable(s.url("The Higgsfield status URL for this request.")),
    cancelUrl: s.nullable(s.url("The Higgsfield cancel URL for this request.")),
    expiresAt: s.nullableString("Timestamp when generated media assets expire."),
    expiresAfter: s.nullableInteger(
      "The retention duration in seconds after the request finishes before generated outputs expire.",
    ),
    images: s.array("Generated image outputs when available.", imageResultSchema),
    video: s.nullable(videoResultSchema),
    audio: s.nullable(audioResultSchema),
    audios: s.array("Generated audio outputs when available.", audioResultSchema),
    error: s.nullableString("The Higgsfield error message when the request failed."),
    raw: s.looseObject("The raw Higgsfield response payload."),
  },
  "A Higgsfield generation request state.",
);

const soulStyleSchema = s.actionOutput(
  {
    id: s.nonEmptyString("The Higgsfield Soul style preset identifier."),
    name: s.nonEmptyString("The display name of the Soul style preset."),
    description: s.nullableString("Description of the Soul style preset."),
    previewUrl: s.nullable(s.url("Preview image URL for the Soul style preset.")),
  },
  "A Higgsfield Soul style preset.",
);

const cameraMotionSchema = s.actionOutput(
  {
    id: s.nonEmptyString("The Higgsfield camera motion preset identifier."),
    name: s.nonEmptyString("The display name of the camera motion preset."),
    description: s.nullableString("Description of the camera motion preset."),
    previewUrl: s.nullable(s.url("Preview media URL for the camera motion preset.")),
    startEndFrame: s.nullableBoolean("Whether the motion preset supports start and end frame control."),
  },
  "A Higgsfield camera motion preset.",
);

const customReferenceOutputSchema = s.actionOutput(
  {
    id: referenceIdSchema,
    name: s.nonEmptyString("The display name of the custom reference."),
    modelVersion: s.nullable(
      s.stringEnum("The Soul model version for this custom reference.", customReferenceModelVersionValues),
    ),
    status: s.stringEnum("The current training status of the custom reference.", customReferenceStatusValues),
    thumbnailUrl: s.nullable(s.url("Thumbnail or preview image URL for the custom reference.")),
    createdAt: s.nullableString("Timestamp when the custom reference was created."),
    inProgressAt: s.nullableString("Timestamp when training started."),
    failReason: s.nullableString("Reason why custom reference training failed, if any."),
    raw: s.looseObject("The raw Higgsfield custom reference payload."),
  },
  "A Higgsfield Soul ID custom reference.",
);

export const higgsfieldAiActions: ProviderActionDefinition[] = [
  defineProviderAction(service, {
    name: "submit_image_generation",
    operationType: "write",
    description: "Submit a Higgsfield image generation request (defaults to Soul Standard).",
    followUpActions: ["higgsfield_ai.get_request_status"],
    asyncLifecycle: {
      startActionId: "higgsfield_ai.submit_image_generation",
      statusActionId: "higgsfield_ai.get_request_status",
      cancelActionId: "higgsfield_ai.cancel_request",
    },
    inputSchema: s.actionInput(
      {
        prompt: s.nonEmptyString("The text prompt describing the image to generate."),
        modelId: modelIdSchema,
        aspectRatio: s.nonEmptyString("The image aspect ratio, such as 16:9 or 3:4."),
        resolution: s.nonEmptyString("The requested image resolution, such as 720p or 1080p."),
        enhancePrompt: s.boolean("Whether Higgsfield should automatically enhance the prompt."),
        styleId: s.nonEmptyString("Soul style preset identifier returned by list_soul_styles."),
        styleStrength: s.number("Strength of the selected Soul style preset between 0 and 1.", {
          minimum: 0,
          maximum: 1,
        }),
        customReferenceId: s.nonEmptyString(
          "Soul ID custom reference identifier to preserve subject likeness; requires an explicit matching modelId (higgsfield-ai/soul/standard for v1, higgsfield-ai/soul/v2/standard for v2, or higgsfield-ai/soul/cinema for cinema).",
        ),
        customReferenceStrength: s.number("Strength of the custom reference between 0 and 1.", {
          minimum: 0,
          maximum: 1,
        }),
        imageReferenceUrl: s.url("Publicly accessible reference image URL to guide composition or subject."),
        batchSize: s.integer("Number of images to generate in one batch (Higgsfield Soul models accept 1 or 4).", {
          minimum: 1,
          maximum: 4,
        }),
        seed: s.integer("Optional deterministic random seed.", { minimum: 1 }),
        cameraFixed: s.boolean("Whether the model camera should remain fixed."),
        idempotencyKey: idempotencyKeySchema,
        webhookUrl: webhookUrlSchema,
        arguments: argumentsSchema,
      },
      ["prompt"],
      "The Higgsfield image generation request.",
    ),
    outputSchema: generationOutputSchema,
  }),
  defineProviderAction(service, {
    name: "submit_video_generation",
    operationType: "write",
    description: "Submit a Higgsfield video generation request (defaults to DoP Standard).",
    followUpActions: ["higgsfield_ai.get_request_status"],
    asyncLifecycle: {
      startActionId: "higgsfield_ai.submit_video_generation",
      statusActionId: "higgsfield_ai.get_request_status",
      cancelActionId: "higgsfield_ai.cancel_request",
    },
    inputSchema: s.actionInput(
      {
        prompt: s.nonEmptyString("The prompt describing the video scene and motion."),
        imageUrl: s.url("Optional publicly accessible source image URL for image-to-video generation."),
        imageUrls: s.array(
          "Optional list of publicly accessible source or keyframe image URLs.",
          s.url("A publicly accessible source image URL."),
          { minItems: 1 },
        ),
        modelId: modelIdSchema,
        duration: s.integer("The requested video duration in seconds.", { minimum: 1 }),
        aspectRatio: s.nonEmptyString("The video aspect ratio, such as 16:9 or 9:16."),
        resolution: s.nonEmptyString("The requested video resolution, such as 720p or 1080p."),
        motions: s.array("Camera motion presets to apply during video generation.", motionInputSchema, { minItems: 1 }),
        cameraMovement: s.nonEmptyString("Named camera movement preset, such as dolly-in or static-shot."),
        generateAudio: s.boolean("Whether to generate synchronized audio with the video."),
        enhancePrompt: s.boolean("Whether Higgsfield should automatically enhance the prompt."),
        seed: s.integer("Optional deterministic random seed.", { minimum: 1 }),
        idempotencyKey: idempotencyKeySchema,
        webhookUrl: webhookUrlSchema,
        arguments: argumentsSchema,
      },
      ["prompt"],
      "The Higgsfield video generation request.",
    ),
    outputSchema: generationOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_request_status",
    operationType: "read",
    description: "Retrieve the current status and outputs for a Higgsfield generation request.",
    inputSchema: s.actionInput({ requestId: requestIdSchema }, ["requestId"], "The Higgsfield request status lookup."),
    outputSchema: generationOutputSchema,
  }),
  defineProviderAction(service, {
    name: "cancel_request",
    operationType: "destructive",
    description: "Cancel a queued Higgsfield generation request.",
    inputSchema: s.actionInput(
      { requestId: requestIdSchema },
      ["requestId"],
      "The Higgsfield request cancellation input.",
    ),
    outputSchema: s.actionOutput(
      {
        requestId: requestIdSchema,
        accepted: s.boolean("Whether Higgsfield accepted the cancellation request."),
      },
      "The Higgsfield cancellation result.",
    ),
  }),
  defineProviderAction(service, {
    name: "delete_request_data",
    operationType: "destructive",
    description: "Delete inputs, outputs, and parameters for a finished Higgsfield generation request.",
    inputSchema: s.actionInput(
      { requestId: requestIdSchema },
      ["requestId"],
      "The Higgsfield request data deletion input.",
    ),
    outputSchema: s.actionOutput(
      {
        requestId: requestIdSchema,
        status: s.nonEmptyString("The deletion status reported by Higgsfield."),
      },
      "The Higgsfield request data deletion result.",
    ),
  }),
  defineProviderAction(service, {
    name: "list_soul_styles",
    operationType: "read",
    description: "List available Higgsfield Soul style presets.",
    inputSchema: s.actionInput(
      {
        modelVersion: s.stringEnum(
          "The Soul model version to fetch styles for (defaults to v1 to match submit_image_generation).",
          soulStyleModelVersionValues,
        ),
      },
      [],
      "The Higgsfield Soul style list request.",
    ),
    outputSchema: s.actionOutput(
      {
        modelVersion: s.stringEnum("The Soul model version for the returned styles.", soulStyleModelVersionValues),
        modelId: s.nonEmptyString("The matching Higgsfield image generation modelId to use with these styles."),
        styles: s.array("Available Higgsfield Soul style presets.", soulStyleSchema),
      },
      "The Higgsfield Soul style presets list.",
    ),
  }),
  defineProviderAction(service, {
    name: "list_motions",
    operationType: "read",
    description: "List available Higgsfield camera motion presets for video generation.",
    inputSchema: s.actionInput({}, [], "No parameters required to list Higgsfield camera motion presets."),
    outputSchema: s.actionOutput(
      {
        motions: s.array("Available Higgsfield camera motion presets.", cameraMotionSchema),
      },
      "The Higgsfield camera motion presets list.",
    ),
  }),
  defineProviderAction(service, {
    name: "create_custom_reference",
    operationType: "write",
    description: "Create a Higgsfield Soul ID custom reference from training image URLs.",
    followUpActions: ["higgsfield_ai.get_custom_reference"],
    asyncLifecycle: {
      startActionId: "higgsfield_ai.create_custom_reference",
      statusActionId: "higgsfield_ai.get_custom_reference",
    },
    inputSchema: s.actionInput(
      {
        name: s.nonEmptyString("Display name for the custom reference (Soul ID).", { maxLength: 100 }),
        imageUrls: s.array(
          "Publicly accessible training image URLs used to build the custom reference (1 to 100 images).",
          s.url("A publicly accessible training image URL."),
          { minItems: 1, maxItems: 100 },
        ),
        modelVersion: s.stringEnum(
          "Optional Soul model version for the custom reference.",
          customReferenceModelVersionValues,
        ),
      },
      ["name", "imageUrls"],
      "The Higgsfield custom reference creation request.",
    ),
    outputSchema: customReferenceOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_custom_references",
    operationType: "read",
    description: "List Higgsfield Soul ID custom references for the authenticated account.",
    inputSchema: s.actionInput(
      {
        page: s.integer("1-based page number to retrieve.", { minimum: 1 }),
        pageSize: s.integer("Maximum number of custom references per page.", { minimum: 1 }),
      },
      [],
      "The Higgsfield custom reference list request.",
    ),
    outputSchema: s.actionOutput(
      {
        total: s.integer("Total number of custom references.", { minimum: 0 }),
        page: s.integer("Current 1-based page number.", { minimum: 1 }),
        pageSize: s.integer("Number of items requested per page.", { minimum: 1 }),
        totalPages: s.integer("Total number of available pages.", { minimum: 0 }),
        items: s.array("Custom references on the current page.", customReferenceOutputSchema),
      },
      "A paginated list of Higgsfield custom references.",
    ),
  }),
  defineProviderAction(service, {
    name: "get_custom_reference",
    operationType: "read",
    description: "Retrieve the current status and metadata for a Higgsfield Soul ID custom reference.",
    inputSchema: s.actionInput(
      { referenceId: referenceIdSchema },
      ["referenceId"],
      "The Higgsfield custom reference lookup input.",
    ),
    outputSchema: customReferenceOutputSchema,
  }),
  defineProviderAction(service, {
    name: "delete_custom_reference",
    operationType: "destructive",
    description: "Delete a Higgsfield Soul ID custom reference.",
    inputSchema: s.actionInput(
      { referenceId: referenceIdSchema },
      ["referenceId"],
      "The Higgsfield custom reference deletion input.",
    ),
    outputSchema: s.actionOutput(
      {
        referenceId: referenceIdSchema,
        deleted: s.boolean("Whether Higgsfield deleted the custom reference."),
      },
      "The Higgsfield custom reference deletion result.",
    ),
  }),
];
