import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import {
  geminiOmniFlashAspectRatios,
  geminiOmniFlashModes,
  geminiOmniFlashResolutions,
  geminiOmniFlashUpscaleResolutions,
} from "./contract.ts";

const service = "gemini_omni_flash";
const resultActionId = "gemini_omni_flash.get_video_generation";

const taskIdSchema = s.string("The opaque Gemini Omni Flash task identifier returned by the selected connection.", {
  minLength: 1,
  maxLength: 512,
});

const submitCrossFieldConstraints: JsonSchema[] = [
  {
    if: { properties: { mode: { const: "upscale" } }, required: ["mode"] },
    then: {
      required: ["videoUrl"],
      not: {
        anyOf: [
          { required: ["prompt"] },
          { required: ["aspectRatio"] },
          { required: ["duration"] },
          { required: ["imageUrl"] },
          { required: ["endImageUrl"] },
          { required: ["imageUrls"] },
          { required: ["referenceVideoUrls"] },
        ],
      },
      properties: {
        resolution: { enum: [...geminiOmniFlashUpscaleResolutions] },
      },
    },
  },
  {
    if: { properties: { mode: { const: "edit" } }, required: ["mode"] },
    then: {
      required: ["prompt", "videoUrl"],
      not: {
        anyOf: [
          { required: ["aspectRatio"] },
          { required: ["duration"] },
          { required: ["imageUrl"] },
          { required: ["endImageUrl"] },
          { required: ["imageUrls"] },
          { required: ["referenceVideoUrls"] },
        ],
      },
    },
  },
  {
    if: { properties: { mode: { const: "extend" } }, required: ["mode"] },
    then: {
      required: ["prompt", "videoUrl"],
      not: {
        anyOf: [
          { required: ["aspectRatio"] },
          { required: ["imageUrl"] },
          { required: ["endImageUrl"] },
          { required: ["imageUrls"] },
          { required: ["referenceVideoUrls"] },
        ],
      },
      properties: {
        duration: { maximum: 10 },
      },
    },
  },
  {
    if: { properties: { mode: { const: "image_to_video" } }, required: ["mode"] },
    then: {
      required: ["prompt", "imageUrl"],
      not: {
        anyOf: [{ required: ["imageUrls"] }, { required: ["referenceVideoUrls"] }, { required: ["videoUrl"] }],
      },
    },
  },
  {
    if: { properties: { mode: { const: "reference_to_video" } }, required: ["mode"] },
    then: {
      required: ["prompt"],
      anyOf: [{ required: ["imageUrls"] }, { required: ["referenceVideoUrls"] }],
      not: {
        anyOf: [{ required: ["imageUrl"] }, { required: ["endImageUrl"] }, { required: ["videoUrl"] }],
      },
    },
  },
  {
    if: { properties: { mode: { const: "text_to_video" } }, required: ["mode"] },
    then: {
      required: ["prompt"],
      not: {
        anyOf: [
          { required: ["imageUrl"] },
          { required: ["endImageUrl"] },
          { required: ["imageUrls"] },
          { required: ["referenceVideoUrls"] },
          { required: ["videoUrl"] },
        ],
      },
    },
  },
  {
    if: { required: ["endImageUrl"] },
    then: {
      required: ["imageUrl"],
      properties: {
        duration: { maximum: 10 },
      },
    },
  },
];

const submitInputSchema: JsonSchema = s.object(
  {
    mode: s.stringEnum(
      "Operation mode. Inferred automatically for text_to_video, image_to_video, and reference_to_video when omitted; required when videoUrl is provided (edit, extend, or upscale).",
      geminiOmniFlashModes,
    ),
    prompt: s.string(
      "Text prompt describing the scene, motion, edit, or extension. Required for all modes except upscale.",
      { minLength: 1, maxLength: 20000 },
    ),
    imageUrl: s.nonEmptyString("Public HTTP(S) URL of the starting frame image for image_to_video mode."),
    endImageUrl: s.nonEmptyString(
      "Optional public HTTP(S) URL of the ending frame image for image_to_video mode. Requires imageUrl and limits duration to 3-10 seconds.",
    ),
    imageUrls: s.array(
      "Reference image HTTP(S) URLs for reference_to_video mode (1-10 items).",
      s.nonEmptyString("A public HTTP(S) reference image URL."),
      { minItems: 1, maxItems: 10 },
    ),
    referenceVideoUrls: s.array(
      "Reference video HTTP(S) URLs for reference_to_video mode (1-3 items).",
      s.nonEmptyString("A public HTTP(S) reference video URL."),
      { minItems: 1, maxItems: 3 },
    ),
    videoUrl: s.nonEmptyString("Public HTTP(S) URL of the source video for edit, extend, or upscale mode."),
    aspectRatio: s.stringEnum(
      "Output video aspect ratio for text_to_video, image_to_video, and reference_to_video modes.",
      geminiOmniFlashAspectRatios,
    ),
    resolution: s.stringEnum(
      "Output video resolution. Upscale supports 720p, 1080p, and 4k only.",
      geminiOmniFlashResolutions,
    ),
    duration: s.integer(
      "Requested video duration in seconds. Supports 3-15s for generation modes (3-10s with endImageUrl or in extend mode); not supported for edit or upscale.",
      { minimum: 3, maximum: 15 },
    ),
  },
  {
    required: [],
    description: "A unified Gemini Omni Flash 1.2 video generation, editing, extension, or upscaling request.",
    allOf: submitCrossFieldConstraints,
  },
);

const videoTaskSchema: JsonSchema = {
  description: "The normalized Gemini Omni Flash video task state.",
  oneOf: [
    s.object(
      "A queued or running Gemini Omni Flash task.",
      {
        taskId: taskIdSchema,
        state: s.literal("processing", { description: "The task is queued or running." }),
        queuePosition: s.integer("The zero-based queue position when available.", {
          minimum: 0,
        }),
      },
      { optional: ["queuePosition"] },
    ),
    s.object(
      "A succeeded Gemini Omni Flash task.",
      {
        taskId: taskIdSchema,
        state: s.literal("succeeded", { description: "The task succeeded." }),
        videoUrl: s.nonEmptyString("The generated video URL."),
        contentType: s.string("The generated video MIME type when available."),
        fileName: s.string("The generated video file name when available."),
        fileSize: s.integer("The generated video file size in bytes when available.", {
          minimum: 0,
        }),
      },
      { optional: ["contentType", "fileName", "fileSize"] },
    ),
    s.object(
      "A failed Gemini Omni Flash task.",
      {
        taskId: taskIdSchema,
        state: s.literal("failed", { description: "The task failed." }),
        error: s.object(
          "The upstream terminal error.",
          {
            code: s.string("The upstream error code when available."),
            message: s.string("The upstream error message when available."),
          },
          { optional: ["code", "message"] },
        ),
      },
      { optional: ["error"] },
    ),
  ],
};

export const geminiOmniFlashActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "submit_video_generation",
    operationType: "write",
    requiredScopes: [],
    description:
      "Submit an asynchronous Google Gemini Omni Flash 1.2 video generation, editing, extension, or upscaling task.",
    followUpActions: [resultActionId],
    asyncLifecycle: {
      startActionId: "gemini_omni_flash.submit_video_generation",
      statusActionId: resultActionId,
    },
    inputSchema: submitInputSchema,
    outputSchema: s.actionOutput({ taskId: taskIdSchema }, "The submitted Gemini Omni Flash task handle."),
  }),
  defineProviderAction(service, {
    name: "get_video_generation",
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve a Google Gemini Omni Flash 1.2 video task state and result when completed.",
    asyncLifecycle: {
      startActionId: "gemini_omni_flash.submit_video_generation",
      statusActionId: resultActionId,
    },
    inputSchema: s.actionInput({ taskId: taskIdSchema }, ["taskId"], "A Gemini Omni Flash task lookup."),
    outputSchema: videoTaskSchema,
  }),
];
