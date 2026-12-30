import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "nodecode";

const questionTextSchema = s.nonEmptyString("The question, such as: Is this message urgent?");

const questionSchema = s.anyOf("One question about the text.", [
  s.object(
    "A yes/no question. The answer's noul field is the probability of yes.",
    {
      type: s.literal("noul", { description: "A yes/no question." }),
      instructions: questionTextSchema,
      criteria: s.requiredObject("What counts as yes and as no.", {
        true: s.string("When the answer is yes."),
        false: s.string("When the answer is no."),
      }),
    },
    { optional: ["criteria"] },
  ),
  s.requiredObject(
    "A question with named options. The answer has the likeliest option and each option's probability.",
    {
      type: s.literal("choice", { description: "A question with named options." }),
      instructions: questionTextSchema,
      criteria: s.record(
        "Two or more options by name, each with a description of when it applies, or null.",
        s.nullableString("When this option applies."),
      ),
    },
  ),
  s.requiredObject("A question on a scale. The answer has each level's probability and their weighted score.", {
    type: s.literal("score", { description: "A question on a scale." }),
    instructions: questionTextSchema,
    criteria: s.array("The levels in order, counted from 0.", s.nonEmptyString("What this level means."), {
      minItems: 2,
    }),
  }),
]);

export const nodecodeActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description: "List the Nodecode models with their kind, context length and prices.",
    inputSchema: s.object("No input parameters are required.", {}),
    outputSchema: s.looseRequiredObject("The model list.", {
      data: s.array("The available models.", s.looseObject("A model record with its id.")),
    }),
  }),
  defineProviderAction(service, {
    name: "create_chat_completion",
    operationType: "read",
    description:
      "Create a non-streaming Nodecode chat completion, optionally with tool calling. Cyber v1 is DeepSeek V4.1 Flash with its refusals removed, intended for authorized security testing.",
    inputSchema: s.looseRequiredObject(
      "The input for a non-streaming chat completion.",
      {
        model: s.withExamples(s.nonEmptyString("The id of a chat model from list_models."), ["nodecode-cyber-v1"]),
        messages: s.array("The conversation history.", s.looseObject("A message with its role and content."), {
          minItems: 1,
        }),
        tools: s.array("Tools and functions the model may call.", s.looseObject("A tool definition.")),
        max_tokens: s.positiveInteger(
          "The maximum number of output tokens. The model's reasoning counts too, so allow at least a few hundred.",
        ),
        temperature: s.number("The sampling temperature.", { minimum: 0, maximum: 2 }),
        top_p: s.number("The nucleus sampling threshold.", { minimum: 0, maximum: 1 }),
        response_format: s.looseObject('The output format, such as {"type": "json_object"}.'),
        stream: s.boolean("Streaming is not supported by connector actions. Omit it or pass false."),
      },
      { optional: ["tools", "max_tokens", "temperature", "top_p", "response_format", "stream"] },
    ),
    outputSchema: s.looseRequiredObject("The chat completion.", {
      choices: s.array("The generated choices.", s.looseObject("A choice with its message.")),
    }),
  }),
  defineProviderAction(service, {
    name: "classify",
    operationType: "read",
    description:
      "Answer named questions about a text with probabilities instead of prose, using the Decide v1 classifier. Each question is answered on its own, so ask independent ones in one call.",
    inputSchema: s.requiredObject("The text and the questions about it.", {
      state: s.nonEmptyString("The text to judge."),
      questions: s.record("The questions, each under a name of your choice.", questionSchema),
    }),
    outputSchema: s.requiredObject("The answers.", {
      answers: s.record(
        "The answers under the questions' names.",
        s.looseObject("An answer with its type and its probabilities."),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "generate_image",
    operationType: "write",
    description:
      "Generate PNG images from a prompt with Image v1 and wait for the result. Each image is billed. They are saved to transit file storage.",
    inputSchema: s.object(
      "The image to generate.",
      {
        prompt: s.nonEmptyString("What to draw."),
        n: s.integer("How many images to generate. Defaults to 1.", { minimum: 1, maximum: 4 }),
        size: s.withExamples(
          s.nonEmptyString(
            "Pixels as WIDTHxHEIGHT. Each side is 256 to 2048 and a multiple of 16. Defaults to 1024x1024.",
          ),
          ["1024x1024", "1536x1024"],
        ),
        seed: s.nonNegativeInteger("Pass the same seed and input to get the same image again."),
      },
      { optional: ["n", "size", "seed"] },
    ),
    outputSchema: s.requiredObject("The generated images.", {
      images: s.array(
        "The images.",
        s.requiredObject("A generated image in transit file storage.", {
          fileId: s.string("The transit file id."),
          downloadUrl: s.string("The temporary download URL."),
          sizeBytes: s.integer("The file size in bytes."),
          name: s.string("The file name."),
          mimeType: s.string("The file type."),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "get_usage",
    operationType: "read",
    description: "Retrieve what the connected Nodecode account has left: its plan's requests and its balance.",
    inputSchema: s.object("No input parameters are required.", {}),
    outputSchema: s.looseRequiredObject("What the account has left.", {
      plan: s.nullable(s.looseObject("The plan with its requests used and left and its reset time, or null.")),
      balance: s.array(
        "The balance per currency.",
        s.looseRequiredObject("One balance.", {
          currency: s.string("The currency code."),
          micros: s.integer("The balance in millionths of the currency unit."),
        }),
      ),
      pays: s.string("What the next request draws on, such as plan, balance or none."),
    }),
  }),
];
