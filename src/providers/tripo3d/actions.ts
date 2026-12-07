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
    if: { properties: { model: { const: "h3.5" } }, required: ["model"] },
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
    if: { properties: { model: { const: "p2" } }, required: ["model"] },
    then: {
      not: {
        anyOf: [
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
    if: { properties: { geometryQuality: { const: "standard" } }, required: ["geometryQuality"] },
    then: {
      properties: {
        faceLimit: { maximum: 2000000 },
      },
    },
  },
  {
    if: {
      properties: { textureQuality: { const: "fast" } },
      required: ["textureQuality", "textureVersion"],
    },
    then: {
      properties: {
        textureVersion: { const: "v3.5-20260815" },
      },
    },
  },
];

const submitGenerationInputSchema: JsonSchema = s.object(
  {
    model: s.stringEnum(
      "Tripo3D model family. Defaults to h3.5 when omitted. p2 supports text_to_3d and image_to_3d only.",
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
      "2 to 4 public HTTP(S) URLs of the same object from different angles ordered [front, left, back, right] (front view required). Supported for h3.5 multiview_to_3d only.",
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
      "Texture quality level. H3.5 supports standard, detailed, and extreme; P2 also supports fast (requires v3.5-20260815 when textureVersion is set).",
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
    orientation: s.stringEnum("Model orientation for h3.5 image_to_3d and multiview_to_3d modes.", tripo3dOrientations),
    autoSize: s.boolean("Auto-scale the generated model to real-world dimensions in meters."),
    upscale: s.boolean("Upscale reference or intermediate concept images before 3D generation (h3.5 only)."),
    modelSeed: s.integer("Seed for geometry generation reproducibility."),
    imageSeed: s.integer("Seed for the intermediate text-to-image step when mode is text_to_3d."),
    textureSeed: s.integer("Seed for texture generation reproducibility."),
    delight: s.boolean("Remove baked-in lighting before texturing with v3.5-20260815 (p2 only)."),
    quad: s.boolean("Generate quad mesh topology instead of triangles (p2 only; limits faceLimit to 25000)."),
    exportUv: s.boolean("Whether to generate UV coordinates for the exported model (p2 only)."),
    exportOrientation: s.stringEnum(
      "Optional forward axis for the exported model (p2 only).",
      tripo3dExportOrientations,
    ),
    textureVersion: s.stringEnum(
      "Texture model version (p2 only). Texture quality 'fast' requires v3.5-20260815.",
      tripo3dTextureVersions,
    ),
    enableSafetyChecker: s.boolean("Whether to run upstream safety screening."),
  },
  {
    required: [],
    description:
      "A unified Tripo3D text-to-3D, image-to-3D, or multiview-to-3D generation request for H3.5 and P2 models.",
    allOf: submitGenerationCrossFieldConstraints,
  },
);

const submitRemeshInputSchema: JsonSchema = s.object(
  {
    meshUrl: s.nonEmptyString(
      "Public HTTP(S) URL of the input 3D model to remesh (GLB, OBJ, FBX, or STL up to 150MB).",
    ),
    quad: s.boolean(
      "Generate quad mesh topology instead of triangles. Forces FBX output and limits faceLimit to 10000.",
    ),
    faceLimit: s.integer(
      "Target face count for the remeshed model. Supports 500-20000 (500-10000 when quad is true).",
      {
        minimum: 500,
        maximum: 20000,
      },
    ),
    bake: s.boolean("Bake textures onto the remeshed model during generation."),
    partNames: s.array(
      "Optional list of segmented part names to preserve as separate parts while remeshing.",
      s.nonEmptyString("A segmented part name returned by mesh segmentation."),
      { minItems: 1 },
    ),
  },
  {
    required: ["meshUrl"],
    description: "A Tripo3D smart low-poly remeshing request.",
    allOf: [
      {
        if: { properties: { quad: { const: true } }, required: ["quad"] },
        then: {
          properties: {
            faceLimit: { maximum: 10000 },
          },
        },
      },
    ],
  },
);

const submitSegmentInputSchema: JsonSchema = s.actionInput(
  {
    meshUrl: s.nonEmptyString(
      "Public HTTP(S) URL of the input 3D model to segment (GLB, OBJ, FBX, or STL up to 150MB).",
    ),
  },
  ["meshUrl"],
  "A Tripo3D semantic mesh segmentation request.",
);

function buildModelFileSchema(description: string): JsonSchema {
  return s.object(
    description,
    {
      url: s.nonEmptyString("The downloadable 3D asset or preview URL."),
      contentType: s.string("The asset MIME type when available."),
      fileName: s.string("The asset file name when available."),
      fileSize: s.integer("The asset file size in bytes when available.", { minimum: 0 }),
    },
    { optional: ["contentType", "fileName", "fileSize"] },
  );
}

const taskResultSchema: JsonSchema = {
  description: "The normalized Tripo3D asynchronous task state.",
  oneOf: [
    s.object(
      "A queued or running Tripo3D task.",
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
      "A succeeded Tripo3D task.",
      {
        taskId: taskIdSchema,
        state: s.literal("succeeded", { description: "The task succeeded." }),
        modelMesh: buildModelFileSchema("The primary generated or processed 3D model file."),
        modelUrls: s.object(
          "Download URLs for different 3D model variants when available.",
          {
            glb: buildModelFileSchema("GLB format 3D model file."),
            fbx: buildModelFileSchema("FBX format 3D model file."),
            baseModel: buildModelFileSchema("Base (untextured) 3D model file."),
            pbrModel: buildModelFileSchema("PBR-textured 3D model file."),
          },
          { optional: ["glb", "fbx", "baseModel", "pbrModel"] },
        ),
        renderedImage: buildModelFileSchema("Preview render image of the 3D model when available."),
        tripoTaskId: s.string("Underlying Tripo task identifier when reported by the upstream."),
        partNames: s.array(
          "Semantic part names returned by mesh segmentation when available.",
          s.nonEmptyString("A segmented mesh part name."),
        ),
      },
      { optional: ["modelUrls", "renderedImage", "tripoTaskId", "partNames"] },
    ),
    s.object(
      "A failed Tripo3D task.",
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

export const tripo3dActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "submit_3d_generation",
    operationType: "write",
    requiredScopes: [],
    description:
      "Submit an asynchronous Tripo3D text-to-3D, image-to-3D, or multiview-to-3D generation task using H3.5 or P2.",
    followUpActions: [resultActionId],
    asyncLifecycle: {
      startActionId: "tripo3d.submit_3d_generation",
      statusActionId: resultActionId,
    },
    inputSchema: submitGenerationInputSchema,
    outputSchema: s.actionOutput({ taskId: taskIdSchema }, "The submitted Tripo3D task handle."),
  }),
  defineProviderAction(service, {
    name: "submit_remesh",
    operationType: "write",
    requiredScopes: [],
    description: "Submit an asynchronous Tripo3D smart low-poly remeshing task to retopologize a 3D mesh.",
    followUpActions: [resultActionId],
    asyncLifecycle: {
      startActionId: "tripo3d.submit_remesh",
      statusActionId: resultActionId,
    },
    inputSchema: submitRemeshInputSchema,
    outputSchema: s.actionOutput({ taskId: taskIdSchema }, "The submitted Tripo3D remesh task handle."),
  }),
  defineProviderAction(service, {
    name: "submit_mesh_segmentation",
    operationType: "write",
    requiredScopes: [],
    description: "Submit an asynchronous Tripo3D mesh segmentation task to split a 3D model into semantic parts.",
    followUpActions: [resultActionId],
    asyncLifecycle: {
      startActionId: "tripo3d.submit_mesh_segmentation",
      statusActionId: resultActionId,
    },
    inputSchema: submitSegmentInputSchema,
    outputSchema: s.actionOutput({ taskId: taskIdSchema }, "The submitted Tripo3D mesh segmentation task handle."),
  }),
  defineProviderAction(service, {
    name: "get_3d_task",
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve a Tripo3D task state and generated or processed 3D model outputs when completed.",
    inputSchema: s.actionInput({ taskId: taskIdSchema }, ["taskId"], "A Tripo3D task lookup."),
    outputSchema: taskResultSchema,
  }),
];
