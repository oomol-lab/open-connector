import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "bf16";

const chatContentParts = s.array(
  "Structured content parts, such as text and image_url blocks for vision-capable models.",
  s.looseObject("A content part."),
  { minItems: 1 },
);

const chatMessageSchema = s.anyOf("An OpenAI-format chat message.", [
  s.looseObject(
    "A user message.",
    {
      role: s.literal("user", { description: "User message role." }),
      content: s.anyOf("User message text or multimodal content parts.", [
        s.nonEmptyString("Message text."),
        chatContentParts,
      ]),
      name: s.string("Optional participant name."),
    },
    { required: ["role", "content"] },
  ),
  s.looseObject(
    "A system or developer instruction message.",
    {
      role: s.stringEnum("Instruction message role.", ["system", "developer"]),
      content: s.anyOf("Instruction text or content parts.", [s.string("Instruction text."), chatContentParts]),
      name: s.string("Optional participant name."),
    },
    { required: ["role", "content"] },
  ),
  s.looseObject(
    "An assistant message carrying reply content.",
    {
      role: s.literal("assistant", { description: "Assistant message role." }),
      content: s.anyOf("Assistant reply text or content parts.", [s.string("Assistant reply text."), chatContentParts]),
      tool_calls: s.array("Tool calls requested by the assistant.", s.looseObject("A tool call."), { minItems: 1 }),
      name: s.string("Optional participant name."),
    },
    { required: ["role", "content"] },
  ),
  s.looseObject(
    "An assistant message requesting one or more tool calls.",
    {
      role: s.literal("assistant", { description: "Assistant message role." }),
      content: s.nullable(
        s.anyOf("Optional assistant text accompanying tool calls.", [
          s.string("Assistant reply text."),
          chatContentParts,
        ]),
      ),
      tool_calls: s.array("Tool calls requested by the assistant.", s.looseObject("A tool call."), { minItems: 1 }),
      name: s.string("Optional participant name."),
    },
    { required: ["role", "tool_calls"] },
  ),
  s.looseObject(
    "A tool result message responding to an assistant tool call.",
    {
      role: s.literal("tool", { description: "Tool result message role." }),
      tool_call_id: s.nonEmptyString("Identifier of the tool call this message responds to."),
      content: s.anyOf("Tool output text or content parts.", [s.string("Tool output text."), chatContentParts]),
    },
    { required: ["role", "tool_call_id", "content"] },
  ),
]);

export const bf16Actions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description:
      "List the text and multimodal chat model IDs available to the connected bf16.ai API key, including smart router aliases such as bf16/auto.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Available models.",
      {
        data: s.array(
          "Model entries.",
          s.object(
            "An available model.",
            {
              id: s.nonEmptyString("Model ID, such as bf16/auto or deepseek/deepseek-v4.1-flash-uncensored."),
            },
            {
              required: ["id"],
              additionalProperties: true,
            },
          ),
        ),
      },
      { required: ["data"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "create_chat_completion",
    operationType: "read",
    description:
      "Generate a non-streaming chat completion on bf16.ai, billed per token from the connected account's prepaid balance.",
    inputSchema: s.object(
      "OpenAI-compatible chat completion parameters. Supported options depend on the model.",
      {
        model: s.withExamples(
          s.nonEmptyString(
            "Model ID from the model list, such as bf16/auto or deepseek/deepseek-v4.1-flash-uncensored.",
          ),
          ["bf16/auto"],
        ),
        messages: s.array("Conversation messages in order.", chatMessageSchema, {
          minItems: 1,
        }),
        temperature: s.number("Sampling temperature, when supported by the model.", { minimum: 0, maximum: 2 }),
        max_tokens: s.positiveInteger("Maximum output token count, when supported by the model."),
        max_completion_tokens: s.positiveInteger("Maximum completion token count, when supported by the model."),
        top_p: s.number("Nucleus sampling probability, when supported by the model.", { minimum: 0, maximum: 1 }),
        tools: s.array("OpenAI-format tool definitions.", s.looseObject("A tool definition.")),
        tool_choice: s.anyOf("Tool selection policy.", [
          s.string("Tool selection mode."),
          s.looseObject("A named tool selection."),
        ]),
        response_format: s.looseObject("Model-supported response format configuration."),
        stop: s.anyOf("Sequences that stop generation.", [
          s.string("A stop sequence."),
          s.array("Stop sequences.", s.string("A stop sequence.")),
        ]),
        seed: s.integer("Sampling seed, when supported by the model."),
        stream: s.literal(false, { description: "Only false or omitted is supported." }),
      },
      { required: ["model", "messages"], additionalProperties: true },
    ),
    outputSchema: s.object(
      "An OpenAI-compatible chat completion.",
      {
        id: s.string("Completion identifier."),
        model: s.string("Model that served the request."),
        choices: s.array("Completion choices.", s.looseObject("A choice with a message and finish reason.")),
        usage: s.looseObject("Token usage for the completion."),
      },
      { required: ["id", "choices"], additionalProperties: true },
    ),
  }),
];
