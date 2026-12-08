import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import {
  tripo3dExportOrientations,
  tripo3dGenerationModes,
  tripo3dGeometryQualities,
  tripo3dH35TextureQualities,
  tripo3dModels,
  tripo3dOrientations,
  tripo3dTextureAlignments,
  tripo3dTextureQualities,
  tripo3dTextureVersions,
} from "./contract.ts";

const service = "tripo3d";
const resultActionId = "tripo3d.get_3d_task";

const taskIdSchema = s.string("The opaque Tripo3D task identifier returned by the selected connection.", {
  minLength: 1,
  maxLength: 512,
});

const submitGenerationCrossFieldConstraints: JsonSchema[] = [
  {
    if: { properties: { mode: { const: "text_to_3d" } }, required: ["mode"] },
    then: {
      required: ["prompt"],
      not: {
        anyOf: [
          { required: ["imageUrl"] },
          { required: ["imageUrls"] },
          { required: ["textureAlignment"] },
          { required: ["orientation"] },
        ],
      },
    },
  },
  {
    if: { properties: { mode: { const: "image_to_3d" } }, required: ["mode"] },
    then: {
      required: ["imageUrl"],
      not: {
        anyOf: [
          { required: ["prompt"] },
          { required: ["negativePrompt"] },
          { required: ["imageSeed"] },
          { required: ["imageUrls"] },
        ],
      },
    },
  },
  {
    if: { properties: { mode: { const: "multiview_to_3d" } }, required: ["mode"] },
    then: {
      required: ["imageUrls"],
      not: {
        anyOf: [
          { required: ["prompt"] },
          { required: ["negativePrompt"] },
          { required: ["imageSeed"] },
          { required: ["imageUrl"] },
        ],
      },
    },
  },
  {
    if: { not: { properties: { model: { const: "P2-20260801" } }, required: ["model"] } },
    then: {
      not: {
        anyOf: [
          { required: ["delight"] },
          { required: ["quad"] },
          { required: ["exportUv"] },
          { required: ["exportOrientation"] },
          { required: ["textureVersion"] },
        ],
      },
      properties: {
        textureQuality: { enum: [...tripo3dH35TextureQualities] },
        faceLimit: { minimum: 1000, maximum: 5000000 },
      },
    },
  },
  {
    if: { properties: { model: { const: "P2-20260801" } }, required: ["model"] },
    then: {
      not: {
        anyOf: [
          { required: ["imageUrls"] },
          { required: ["geometryQuality"] },
          { required: ["textureAlignment"] },
          { required: ["orientation"] },
          { required: ["upscale"] },
          { properties: { mode: { const: "multiview_to_3d" } }, required: ["mode"] },
        ],
      },
      properties: {
        faceLimit: { minimum: 48, maximum: 50000 },
      },
    },
  },
  {
    if: { properties: { quad: { const: true } }, required: ["quad"] },
    then: {
      properties: {
        faceLimit: { maximum: 25000 },
      },
    },
  },
  {
    if: {
      not: {
        properties: { geometryQuality: { const: "detailed" } },
        required: ["geometryQuality"],
      },
    },
    then: {
      properties: {
        faceLimit: { maximum: 2000000 },
      },
    },
  },
];

const submitGenerationInputSchema = {
  ...s.actionInput(
    {
      model: s.stringEnum(
        "Official model version. Defaults to v3.5-20261108 (H3.5). This integration supports P2-20260801 for text and single-image generation.",
        tripo3dModels,
      ),
      mode: s.stringEnum(
        "Generation mode. Inferred automatically from imageUrl (image_to_3d), imageUrls (multiview_to_3d), or text_to_3d when omitted.",
        tripo3dGenerationModes,
      ),
      prompt: s.string(
        "Text description of the 3D object to generate (1-1024 characters). Required for text_to_3d and unsupported for image modes.",
        { minLength: 1, maxLength: 1024 },
      ),
      negativePrompt: s.string(
        "Text describing features to avoid in the generated model (1-255 characters). Supported for text_to_3d only.",
        { minLength: 1, maxLength: 255 },
      ),
      imageUrl: s.nonEmptyString("Public HTTP(S) URL of the input image for image_to_3d mode."),
      imageUrls: s.array(
        "2 to 4 public HTTP(S) URLs of the same object from different angles ordered [front, left, back, right], with no skipped views (front view required). This connector exposes these views only for H3.5 multiview_to_3d.",
        s.nonEmptyString("A public HTTP(S) view image URL."),
        { minItems: 2, maxItems: 4 },
      ),
      faceLimit: s.integer(
        "Maximum face count for the generated mesh. H3.5 supports 1000-2000000 (standard geometry) or up to 5000000 (detailed geometry); P2 supports 48-50000 (up to 25000 when quad is true).",
        { minimum: 48, maximum: 5000000 },
      ),
      texture: s.boolean(
        "Whether to generate textures for the model. Set both texture and pbr to false to generate an untextured mesh.",
      ),
      pbr: s.boolean(
        "Whether to generate PBR materials. Enabling PBR (default true) also enables textures; set both texture and pbr to false for an untextured mesh.",
      ),
      textureQuality: s.stringEnum(
        "Texture quality level. This integration supports standard, detailed, and extreme for H3.5, and also fast for P2.",
        tripo3dTextureQualities,
      ),
      geometryQuality: s.stringEnum(
        "Geometry detail level for h3.5 models (standard or detailed).",
        tripo3dGeometryQualities,
      ),
      textureAlignment: s.stringEnum(
        "How textures are aligned for h3.5 image_to_3d and multiview_to_3d modes.",
        tripo3dTextureAlignments,
      ),
      orientation: s.stringEnum(
        "Model orientation for h3.5 image_to_3d and multiview_to_3d modes.",
        tripo3dOrientations,
      ),
      autoSize: s.boolean("Auto-scale the generated model to real-world dimensions in meters."),
      upscale: s.boolean(
        "Upscale reference or intermediate concept images before 3D generation (exposed by this connector for H3.5 only).",
      ),
      modelSeed: s.integer("Seed for geometry generation reproducibility."),
      imageSeed: s.integer("Seed for the intermediate text-to-image step when mode is text_to_3d."),
      textureSeed: s.integer("Seed for texture generation reproducibility."),
      delight: s.boolean(
        "Remove baked-in lighting before texturing with v3.5-20260815 (exposed by this connector for P2 only).",
      ),
      quad: s.boolean(
        "Generate quad mesh topology instead of triangles (exposed by this connector for P2 only; limits faceLimit to 25000).",
      ),
      exportUv: s.boolean(
        "Whether to generate UV coordinates for the exported model (exposed by this connector for P2 only).",
      ),
      exportOrientation: s.stringEnum(
        "Optional forward axis for the exported model (exposed by this connector for P2 only).",
        tripo3dExportOrientations,
      ),
      textureVersion: s.stringEnum(
        "Texture model version (exposed by this connector for P2 only). v3.0-20250812 is an official alias of v3.5-20260815, including fast quality.",
        tripo3dTextureVersions,
      ),
    },
    [],
    "A unified Tripo3D text-to-3D, image-to-3D, or multiview-to-3D generation request for H3.5 and P2 models.",
  ),
  allOf: submitGenerationCrossFieldConstraints,
};

const taskResultSchema = s.actionOutput(
  {
    taskId: taskIdSchema,
    state: s.stringEnum("Normalized task state.", ["processing", "succeeded", "failed", "cancelled", "expired"]),
    progress: s.integer("Upstream progress percentage when available.", {
      minimum: 0,
      maximum: 100,
    }),
    modelUrl: s.string("Download URL of the generated model when available."),
    renderedImageUrl: s.string("Preview render URL when available."),
    filesExpired: s.boolean("Whether the generated assets have expired."),
    filesExpireAt: s.string("Asset expiration timestamp when reported by the upstream."),
    output: s.looseObject("Original task output, including additional upstream fields.", {}),
    error: s.object(
      "Task failure details.",
      {
        code: s.string("Upstream error code."),
        message: s.string("Upstream error message."),
      },
      { optional: ["code", "message"] },
    ),
  },
  "Tripo task state and available generated assets.",
  ["taskId", "state"],
);

export const tripo3dActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "submit_3d_generation",
    operationType: "write",
    requiredScopes: [],
    description: "Submit an asynchronous Tripo3D text, image or multiview 3D generation task.",
    followUpActions: [resultActionId],
    asyncLifecycle: { startActionId: "tripo3d.submit_3d_generation", statusActionId: resultActionId },
    inputSchema: submitGenerationInputSchema,
    outputSchema: s.actionOutput({ taskId: taskIdSchema }, "The submitted task handle."),
  }),
  defineProviderAction(service, {
    name: "get_3d_task",
    asyncLifecycle: { startActionId: "tripo3d.submit_3d_generation", statusActionId: resultActionId },
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve the task state and generated 3D model output when completed.",
    inputSchema: s.actionInput({ taskId: taskIdSchema }, ["taskId"], "A task lookup."),
    outputSchema: taskResultSchema,
  }),
];
