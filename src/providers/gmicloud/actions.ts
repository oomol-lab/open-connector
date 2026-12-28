import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "gmicloud";
const videoLifecycle = {
  startActionId: `${service}.submit_video_request`,
  statusActionId: `${service}.get_video_request`,
};

const videoModelIdSchema = s.nonEmptyString("A video model id returned by list_video_models.");

const chatCompletionInputSchema = s.looseRequiredObject(
  "The input for a non-streaming GMI Cloud chat completion. Parameter support varies by model.",
  {
    model: s.nonEmptyString("The model id from list_models."),
    messages: s.array("The conversation history.", s.looseObject("A message with its role and content."), {
      minItems: 1,
    }),
    tools: s.array("Tools and functions the model may call.", s.looseObject("A tool definition.")),
    max_tokens: s.positiveInteger("The maximum number of output tokens."),
    temperature: s.number("The sampling temperature.", { minimum: 0, maximum: 2 }),
    top_p: s.number("The nucleus sampling threshold.", { minimum: 0, maximum: 1 }),
    top_k: s.positiveInteger("The top-k sampling limit."),
    ignore_eos: s.boolean("Whether to continue past the end-of-sequence token."),
    stop: s.array("Stop sequences.", s.string("A stop sequence."), { maxItems: 4 }),
    response_format: s.looseObject('The output format, such as {"type": "json_object"}.'),
    context_length_exceeded_behavior: s.stringEnum("What to do when the context is too long.", ["truncate", "error"]),
    stream: s.boolean("Streaming is not supported by connector actions. Omit it or pass false."),
  },
  {
    optional: [
      "tools",
      "max_tokens",
      "temperature",
      "top_p",
      "top_k",
      "ignore_eos",
      "stop",
      "response_format",
      "context_length_exceeded_behavior",
      "stream",
    ],
  },
);

const videoRequestSchema = s.looseRequiredObject(
  "A GMI Cloud video request.",
  {
    request_id: s.nonEmptyString("The request id used with get_video_request."),
    status: s.string("The request status, such as queued, dispatched, processing, success, failed or cancelled."),
    model: s.string("The model that runs the request."),
    outcome: s.nullable(s.looseObject("The result, including file URLs such as video_url once the request succeeds.")),
    created_at: s.integer("The Unix timestamp when the request was created."),
    updated_at: s.integer("The Unix timestamp when the request was last updated."),
    queued_at: s.integer("The Unix timestamp when the request was queued."),
  },
  { optional: ["model", "outcome", "created_at", "updated_at", "queued_at"] },
);

export const gmicloudActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description: "List the GMI Cloud language models available to the connected API key.",
    inputSchema: s.object("No input parameters are required.", {}),
    outputSchema: s.looseRequiredObject("The model list.", {
      data: s.array("The available models.", s.looseObject("A model record with its id.")),
    }),
  }),
  defineProviderAction(service, {
    name: "create_chat_completion",
    operationType: "read",
    description: "Create a non-streaming GMI Cloud chat completion, optionally with tool calling.",
    inputSchema: chatCompletionInputSchema,
    outputSchema: s.looseRequiredObject("The chat completion.", {
      choices: s.array("The generated choices.", s.looseObject("A choice with its message.")),
    }),
  }),
  defineProviderAction(service, {
    name: "list_video_models",
    operationType: "read",
    description: "List the GMI Cloud video model ids available to the connected API key.",
    inputSchema: s.object("No input parameters are required.", {}),
    outputSchema: s.looseRequiredObject("The video model list.", {
      model_ids: s.stringArray("The video model ids."),
    }),
  }),
  defineProviderAction(service, {
    name: "get_video_model",
    operationType: "read",
    description:
      "Retrieve one GMI Cloud video model with its parameters. Read it before building a video request payload.",
    inputSchema: s.requiredObject("Input for selecting a video model.", { model: videoModelIdSchema }),
    outputSchema: s.looseRequiredObject(
      "The video model details.",
      {
        model: s.string("The model id."),
        parameters: s.array("The payload parameters.", s.looseObject("A parameter with its name and type.")),
      },
      { optional: ["parameters"] },
    ),
  }),
  defineProviderAction(service, {
    name: "submit_video_request",
    asyncLifecycle: videoLifecycle,
    followUpActions: [videoLifecycle.statusActionId],
    operationType: "write",
    description:
      "Queue an asynchronous GMI Cloud video request, which may be billed. Poll get_video_request, passing the returned request_id as requestId, for the status and result.",
    inputSchema: s.requiredObject("The video request.", {
      model: videoModelIdSchema,
      payload: s.looseObject("The model parameters listed by get_video_model, such as prompt."),
    }),
    outputSchema: videoRequestSchema,
  }),
  defineProviderAction(service, {
    name: "get_video_request",
    asyncLifecycle: videoLifecycle,
    operationType: "read",
    description: "Retrieve the status of a GMI Cloud video request and, once it succeeds, the result in outcome.",
    inputSchema: s.requiredObject("Input for selecting a video request.", {
      requestId: s.nonEmptyString("The request_id returned by submit_video_request."),
    }),
    outputSchema: videoRequestSchema,
  }),
];
