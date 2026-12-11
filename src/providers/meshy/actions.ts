import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import {
  meshyAiModels,
  meshyGenerationModes,
  meshyGeometryResolutions,
  meshyOriginPositions,
  meshyPoseModes,
  meshySmartTopologyModels,
  meshyTargetFormats,
  meshyTextureModels,
  meshyTextureResolutions,
  meshyTopologies,
} from "./contract.ts";

const service = "meshy";
const statusActionId = "meshy.get_3d_task";
const startActionId = "meshy.submit_3d_generation";

const taskIdSchema = s.nonEmptyString("The Meshy task ID returned by submit_3d_generation.", { maxLength: 128 });
const imageUrlDescription =
  "A public HTTP(S) URL or a data URI (data:image/png;base64,...) of a JPG, PNG or WebP image of at most 20 MB.";

const smartTopologyModel: JsonSchema = {
  properties: { aiModel: { enum: [...meshySmartTopologyModels] } },
  required: ["aiModel"],
};

const inputConstraints: JsonSchema[] = [
  s.requireExactlyOneProperty({}, ["prompt", "imageUrl", "imageUrls"]),
  { if: { properties: { mode: { const: "text_to_3d" } }, required: ["mode"] }, then: { required: ["prompt"] } },
  { if: { properties: { mode: { const: "image_to_3d" } }, required: ["mode"] }, then: { required: ["imageUrl"] } },
  {
    if: { properties: { mode: { const: "multi_image_to_3d" } }, required: ["mode"] },
    then: { required: ["imageUrls"] },
  },
  { if: { required: ["imageUrls"] }, then: { not: smartTopologyModel } },
  // Multi-image to 3D only paints with meshy-7 or meshy-n1. A mesh-only task sends no texture model.
  {
    if: {
      required: ["imageUrls"],
      not: { properties: { shouldTexture: { const: false } }, required: ["shouldTexture"] },
    },
    then: { not: { properties: { textureModel: { const: "meshy-6-lite" } }, required: ["textureModel"] } },
  },
  { not: { required: ["texturePrompt", "textureImageUrl"] } },
];

const submitGenerationInputSchema = {
  ...s.actionInput(
    {
      mode: s.stringEnum(
        "Generation mode. When omitted it is inferred: imageUrls means multi_image_to_3d, imageUrl means image_to_3d, otherwise text_to_3d.",
        meshyGenerationModes,
      ),
      prompt: s.nonWhitespaceString("Description of the object to generate, for text_to_3d.", { maxLength: 800 }),
      imageUrl: s.nonEmptyString(`The input image for image_to_3d. ${imageUrlDescription}`),
      imageUrls: s.array(
        "1 to 4 images of the same object for multi_image_to_3d, front view first.",
        s.nonEmptyString(imageUrlDescription),
        { minItems: 1, maxItems: 4 },
      ),
      aiModel: s.stringEnum(
        "The model that builds the mesh. Defaults to latest (Meshy 7.5). meshy-t2.5, meshy-t2 and meshy-t3-preview are Smart Topology models that build a clean low-face mesh and are not available for multi_image_to_3d.",
        meshyAiModels,
      ),
      shouldTexture: s.boolean("Whether to texture the model. Defaults to true; false returns the mesh only."),
      textureModel: s.stringEnum(
        "The model that paints the mesh when shouldTexture is not false. This connector sends meshy-7 when it is omitted, because Meshy requires a texture model for a textured task. multi_image_to_3d accepts only meshy-7 and meshy-n1.",
        meshyTextureModels,
      ),
      texturePrompt: s.nonWhitespaceString(
        "Text that guides the texture. Not supported with the meshy-n1 texture model. Do not combine with textureImageUrl.",
        { maxLength: 800 },
      ),
      textureImageUrl: s.nonEmptyString(
        `An image that guides the texture. Do not combine with texturePrompt. ${imageUrlDescription}`,
      ),
      enablePbr: s.boolean("Also generate metallic, roughness and normal maps. Not supported with meshy-n1."),
      textureResolution: s.stringEnum(
        "Base color texture size. 4k and 8k need the meshy-7 texture model.",
        meshyTextureResolutions,
      ),
      geometryResolution: s.stringEnum(
        "Geometry detail. 2k and 4k add extra passes and need meshy-7.5, meshy-7.1 or latest.",
        meshyGeometryResolutions,
      ),
      shouldRemesh: s.boolean(
        "Remesh the generated model (to about 30,000 faces unless targetPolycount is set). Defaults to false, except true for meshy-6-lite.",
      ),
      targetPolycount: s.integer(
        "Number of faces to aim for when remeshing or with a Smart Topology model. The allowed range depends on the model; Meshy rejects values outside it.",
        { minimum: 100, maximum: 300000 },
      ),
      topology: s.stringEnum(
        "Face type, quad or triangle. Applies to meshy-t3-preview and to a remeshed meshy-7.5 or meshy-7.1 model.",
        meshyTopologies,
      ),
      poseMode: s.stringEnum("Pose for a character model. Omit for the pose in the input.", meshyPoseModes),
      targetFormats: s.array("File formats to generate.", s.stringEnum("A model file format.", meshyTargetFormats), {
        minItems: 1,
        uniqueItems: true,
      }),
      autoSize: s.boolean("Estimate the object's real-world height and scale the model to it."),
      originAt: s.stringEnum("Where to place the model origin when autoSize is true.", meshyOriginPositions),
      moderation: s.boolean("Screen the text and image inputs for harmful content before generating."),
    },
    [],
    "A Meshy text, image or multi-image to 3D generation request.",
  ),
  allOf: inputConstraints,
};

const taskOutputSchema = s.actionOutput(
  {
    taskId: taskIdSchema,
    type: s.string("Meshy task type, such as text-to-3d, image-to-3d or multi-image-to-3d."),
    state: s.stringEnum("Normalized task state.", ["processing", "succeeded", "failed", "cancelled"]),
    status: s.string("Meshy task status: PENDING, IN_PROGRESS, SUCCEEDED, FAILED or CANCELED."),
    progress: s.integer("Percentage of the work done.", { minimum: 0, maximum: 100 }),
    modelUrl: s.string("Download URL of the GLB model when available."),
    modelUrls: s.record("Download URLs of the generated model, keyed by file format.", s.string("A signed URL.")),
    thumbnailUrl: s.string("Preview image URL when available."),
    expiresAt: s.integer("Time the download URLs stop working, in Unix milliseconds, when Meshy reports it."),
    consumedCredits: s.integer("Credits charged for the task, after any refund."),
    output: s.looseObject("The task output as Meshy returns it, including texture URLs.", {}),
    error: s.object(
      "Failure details when the task failed.",
      {
        type: s.string("Meshy error category. invalid_input means the same input will fail again."),
        code: s.string("Meshy error code."),
        message: s.string("Meshy error message."),
      },
      { optional: ["type", "code", "message"] },
    ),
  },
  "Meshy task state and the generated files once it succeeds.",
  ["taskId", "state", "status"],
);

export const meshyActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "submit_3d_generation",
    operationType: "write",
    requiredScopes: [],
    description:
      "Start an asynchronous Meshy task that turns a text prompt, one image or up to four images of the same object into a 3D model. Spends Meshy credits.",
    followUpActions: [statusActionId],
    asyncLifecycle: { startActionId, statusActionId },
    inputSchema: submitGenerationInputSchema,
    outputSchema: s.actionOutput({ taskId: taskIdSchema }, "The submitted task."),
  }),
  defineProviderAction(service, {
    name: "get_3d_task",
    operationType: "read",
    requiredScopes: [],
    description: "Read a Meshy task's state and, once it succeeds, the generated model files.",
    asyncLifecycle: { startActionId, statusActionId },
    inputSchema: s.actionInput({ taskId: taskIdSchema }, ["taskId"], "A task lookup."),
    outputSchema: taskOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_balance",
    operationType: "read",
    requiredScopes: [],
    description: "Read how many Meshy credits the account can spend. Free to call.",
    inputSchema: s.actionInput({}, [], "No input."),
    outputSchema: s.actionOutput(
      {
        balance: s.integer("Credits the account can spend."),
        monthlyCredits: s.integer("Credits from the monthly plan allowance."),
        permanentCredits: s.integer("Credits that do not expire."),
        monthlyResetsAt: s.nullableInteger("Time of the next monthly refresh, in Unix milliseconds."),
      },
      "The account credit balance.",
      ["balance"],
    ),
  }),
];
