import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "kunavo";

export const kunavoActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_chat_models",
    operationType: "read",
    description:
      "Find current Kunavo chat model IDs, context limits and capabilities without generating a completion. Excludes models that require other endpoints.",
    inputSchema: s.object("No parameters.", {}),
    outputSchema: s.requiredObject("Models that accept chat completions.", {
      data: s.array(
        "Chat models in catalog order.",
        s.object(
          "A model that accepts chat messages.",
          {
            id: s.nonWhitespaceString("Use this exact ID as the model in create_chat_completion."),
            name: s.string("Display name."),
            context_length: s.nullableInteger("Context window in tokens, if known."),
            max_output_tokens: s.nullableInteger("Maximum tokens in one response, if known."),
            capabilities: s.stringArray("Model features. The connector itself only supports non-streaming chat."),
          },
          { required: ["id"] },
        ),
      ),
    }),
    followUpActions: ["kunavo.create_chat_completion"],
  }),
  defineProviderAction(service, {
    name: "create_chat_completion",
    operationType: "read",
    description:
      "Send a conversation to a Kunavo chat model and return one non-streaming response. Inference is billed at the selected model's rate. A timed-out request may still incur a charge.",
    inputSchema: s.object(
      "Chat parameters. Optional features depend on the selected model.",
      {
        model: s.nonWhitespaceString("Exact ID from list_chat_models. A family name such as sonnet is insufficient."),
        messages: s.array(
          "Conversation in chronological order.",
          s.looseObject("A chat message with a role and content or tool calls."),
          { minItems: 1 },
        ),
        max_tokens: s.positiveInteger("Output token limit for this request."),
        temperature: s.number("Sampling temperature.", { minimum: 0, maximum: 2 }),
        top_p: s.number("Nucleus sampling threshold.", { minimum: 0, maximum: 1 }),
        seed: s.integer("Sampling seed."),
        stop: s.anyOf("Stop generation at a matching sequence.", [
          s.string("One stop sequence."),
          s.stringArray("Alternative stop sequences."),
        ]),
        tools: s.array("Tools the model can request.", s.looseObject("A tool definition.")),
        tool_choice: s.anyOf("How the model chooses tools.", [
          s.string("A selection mode such as auto or none."),
          s.looseObject("A specific tool to call."),
        ]),
        response_format: s.looseObject("Output format requested from the model."),
        stream: s.literal(false, { description: "Omit or set to false to receive a single JSON response." }),
      },
      { required: ["model", "messages"] },
    ),
    outputSchema: s.object(
      "Chat completion returned by Kunavo.",
      {
        id: s.string("Completion ID."),
        model: s.string("Model used for this completion."),
        choices: s.array("Generated replies.", s.looseObject("A message and its finish reason.")),
        usage: s.object(
          "Token counts for this request.",
          {
            prompt_tokens: s.integer("Input tokens."),
            completion_tokens: s.integer("Generated tokens."),
            total_tokens: s.integer("Total input and generated tokens."),
          },
          { additionalProperties: true },
        ),
      },
      { required: ["id", "choices"], additionalProperties: true },
    ),
  }),
];
