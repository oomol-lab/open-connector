import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "imagineart";

const generationOutputSchema = s.object(
  "A generation. Poll get_generation_status until data.status is completed or failed.",
  {
    status: s.string("Request status, such as success."),
    data: s.object(
      "The generation.",
      {
        id: s.nonEmptyString("Generation ID. Pass it to get_generation_status."),
        status: s.stringEnum("Generation progress.", ["pending", "processing", "completed", "failed"]),
        images: s.array(
          "Generated images, once completed. URLs are signed and expire, so download what you keep.",
          s.looseObject("A generated image with a url."),
        ),
        videos: s.array(
          "Generated videos, once completed. URLs are signed and expire, so download what you keep.",
          s.looseObject("A generated video with a url."),
        ),
      },
      { required: ["id", "status"], additionalProperties: true },
    ),
  },
  { required: ["status", "data"], additionalProperties: true },
);

function generateAction(name: "generate_image" | "generate_video", kind: "image" | "video", examples: string) {
  return defineProviderAction(service, {
    name,
    operationType: "write",
    description: `Start an asynchronous ${kind} generation on ImagineArt, billed in credits. Returns a pending generation; poll get_generation_status for the result.`,
    inputSchema: s.object(
      "Model and its inputs. Only the inputs list_models lists for the model are accepted; any other field is rejected.",
      {
        model: s.nonEmptyString(`Model ID from list_models, such as ${examples}.`),
        input: s.looseObject(
          "Model inputs from list_models, such as prompt and aspect_ratio for text-to-image models. URL inputs must be public https URLs.",
        ),
      },
      { required: ["model", "input"] },
    ),
    outputSchema: generationOutputSchema,
    followUpActions: [`${service}.get_generation_status`],
    asyncLifecycle: {
      startActionId: `${service}.${name}`,
      statusActionId: `${service}.get_generation_status`,
    },
  });
}

export const imagineartActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description:
      "List the image and video models available to the connected ImagineArt API key, with each model's inputs and allowed values.",
    inputSchema: s.object(
      "Optional pagination.",
      {
        limit: s.positiveInteger("Maximum number of models to return."),
        cursor: s.nonEmptyString("Pagination cursor from a previous response."),
      },
      { optional: ["limit", "cursor"] },
    ),
    outputSchema: s.object(
      "Available models.",
      {
        status: s.string("Request status, such as success."),
        data: s.array(
          "Model entries.",
          s.object(
            "An available model.",
            {
              id: s.nonEmptyString("Model ID, such as imagineart-2.0."),
              type: s.stringEnum("Model kind.", ["image", "video"]),
              inputs: s.array("Inputs the model accepts.", s.looseObject("An input with name, kind and required.")),
              outputs: s.array("Outputs the model produces.", s.looseObject("An output with name and kind.")),
            },
            { required: ["id", "type"], additionalProperties: true },
          ),
        ),
        pagination: s.looseObject("Pagination with limit, has_more and next_cursor."),
      },
      { required: ["status", "data"], additionalProperties: true },
    ),
  }),
  generateAction("generate_image", "image", "imagineart-2.0, imagineart-2.0-edit or nano-banana-3"),
  generateAction("generate_video", "video", "kling-4.5, seedance-2.5 or imagineart-frame-1.0"),
  defineProviderAction(service, {
    name: "get_generation_status",
    operationType: "read",
    description:
      "Check an ImagineArt generation. Completed image results are in data.images and video results in data.videos; failed generations are refunded.",
    inputSchema: s.object(
      "The generation to check.",
      { id: s.nonEmptyString("Generation ID returned by generate_image or generate_video.") },
      { required: ["id"] },
    ),
    outputSchema: generationOutputSchema,
  }),
];
