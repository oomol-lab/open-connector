import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { geminiOmniFlashAspectRatios, geminiOmniFlashModes, geminiOmniFlashResolutions } from "./contract.ts";

const service = "gemini_omni_flash";
const resultActionId = "gemini_omni_flash.get_video_generation";

const taskIdSchema = s.string("The opaque Gemini Omni Flash task identifier returned by the selected connection.", {
  minLength: 1,
  maxLength: 512,
});

const submitCrossFieldConstraints: JsonSchema[] = [
  {
    if: { properties: { duration: { minimum: 11 } }, required: ["duration"] },
    then: { properties: { referenceVideoUrls: { maxItems: 1 } } },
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

const submitInputSchema = {
  ...s.actionInput(
    {
      mode: s.stringEnum(
        "Operation mode. Inferred automatically for text_to_video, image_to_video, and reference_to_video when omitted; required when videoUrl is provided (edit or extend).",
        geminiOmniFlashModes,
      ),
      prompt: s.string("Text prompt describing the scene, motion, edit, or extension. Required for all modes.", {
        minLength: 1,
        maxLength: 20000,
      }),
      imageUrl: s.nonEmptyString("Public HTTP(S) URL of the starting frame image for image_to_video mode."),
      endImageUrl: s.nonEmptyString(
        "Optional public HTTP(S) URL of the ending frame image for image_to_video mode. Requires imageUrl and limits duration to 3-10 seconds.",
      ),
      imageUrls: s.array(
        "Reference image HTTP(S) URLs for reference_to_video mode (1-6 items).",
        s.nonEmptyString("A public HTTP(S) reference image URL."),
        { minItems: 1, maxItems: 6 },
      ),
      referenceVideoUrls: s.array(
        "Reference video HTTP(S) URLs, each at most 3 seconds. Up to 3 references for outputs of 3-10 seconds; at most 1 for 11-15 seconds.",
        s.nonEmptyString("A public HTTP(S) reference video URL."),
        { minItems: 1, maxItems: 3 },
      ),
      videoUrl: s.nonEmptyString(
        "Public HTTP(S) URL of the source video, at most 15 seconds for edit. Extension adds 3-10 seconds up to a 30-second total.",
      ),
      aspectRatio: s.stringEnum(
        "Output video aspect ratio for text_to_video, image_to_video, and reference_to_video modes.",
        geminiOmniFlashAspectRatios,
      ),
      resolution: s.stringEnum("Output video resolution. Defaults to 720p.", geminiOmniFlashResolutions),
      duration: s.integer(
        "Requested video duration in seconds. Supports 3-15s for generation modes (3-10s with endImageUrl or in extend mode); not supported for edit. Defaults to 10 seconds.",
        { minimum: 3, maximum: 15 },
      ),
    },
    ["prompt"],
    "A unified Gemini Omni Flash 1.2 video generation, editing or extension request. Direct connections support media up to 100 MiB with streaming transit storage; deployments without streaming storage are limited to 8 MiB per media file. Storage capacity may impose a smaller limit.",
  ),
  allOf: submitCrossFieldConstraints,
};

const videoTaskSchema: JsonSchema = {
  description: "The normalized Gemini Omni Flash video task state.",
  oneOf: [
    s.object(
      "A queued or running Gemini Omni Flash task.",
      {
        taskId: taskIdSchema,
        state: {
          type: "string",
          const: "processing",
          description: "The task is queued or running.",
        },
      },
      { required: ["taskId", "state"] },
    ),
    s.object(
      "A succeeded Gemini Omni Flash task.",
      {
        taskId: taskIdSchema,
        state: {
          type: "string",
          const: "succeeded",
          description: "The task succeeded.",
        },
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
        state: {
          type: "string",
          const: "failed",
          description: "The task failed.",
        },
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
    description: "Submit an asynchronous Google Gemini Omni Flash video generation, editing or extension task.",
    followUpActions: [resultActionId],
    asyncLifecycle: { startActionId: "gemini_omni_flash.submit_video_generation", statusActionId: resultActionId },
    inputSchema: submitInputSchema,
    outputSchema: s.actionOutput({ taskId: taskIdSchema }, "The submitted task handle."),
  }),
  defineProviderAction(service, {
    name: "get_video_generation",
    asyncLifecycle: { startActionId: "gemini_omni_flash.submit_video_generation", statusActionId: resultActionId },
    operationType: "read",
    requiredScopes: [],
    description:
      "Retrieve the task state and generated video output when completed. Direct connections deliver up to 100 MiB with streaming transit storage, or 8 MiB without it, subject to the storage capacity.",
    inputSchema: s.actionInput({ taskId: taskIdSchema }, ["taskId"], "A task lookup."),
    outputSchema: videoTaskSchema,
  }),
];
