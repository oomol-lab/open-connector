import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "studiorouter";
const jobLifecycle = {
  startActionId: `${service}.create_job`,
  statusActionId: `${service}.get_job`,
};

const modelIdSchema = s.nonEmptyString(
  "The model id from list_models, such as muse-image-2, wan-3.0 or seed-audio-1.5.",
);
const mediaTypeSchema = s.stringEnum("The media the model generates.", ["video", "image", "audio"]);

const providerSchema = s.nonEmptyString("Provider name from get_model.");
const projectSchema = s.nonEmptyString("Project ID or exact name.", { maxLength: 80 });
const generationProperties = {
  model: modelIdSchema,
  prompt: s.nonEmptyString(
    "What to generate, or how to change the inputs. Only modes that take no prompt, such as upscale and translate, can omit it.",
  ),
  mode: s.nonEmptyString(
    "One of the modes get_model lists for the model, such as text, first_frame or image_edit. Inferred from the inputs when omitted.",
  ),
  inputs: s.looseObject(
    'Public media URLs by the input names get_model lists for the mode, such as {"image": "https://..."} or {"reference_images": ["https://..."]}.',
  ),
  options: s.looseObject(
    'Settings by the option names get_model lists for the mode, such as {"resolution": "720p", "duration": 5}. Omitted options take the model default.',
  ),
  provider: s.anyOf("Select a provider or specify the order to try them. Omit to use the cheapest eligible provider.", [
    providerSchema,
    s.array("Providers in preferred order. The list implies fallback through all entries.", providerSchema, {
      minItems: 1,
      maxItems: 6,
    }),
  ]),
  fallback: s.anyOf("By default only the cheapest provider runs. Fallback can increase the amount held.", [
    s.boolean("Allow up to three providers when true."),
    s.integer("Number of additional providers to try.", { minimum: 0, maximum: 5 }),
  ]),
};
const generationOptional = ["prompt", "mode", "inputs", "options", "provider", "fallback"];

const jobSchema = s.looseRequiredObject(
  "A Studio Router job. Poll get_job until status is succeeded, failed, blocked or canceled.",
  {
    id: s.nonEmptyString("The job id used with get_job."),
    status: s.stringEnum("The job status. blocked means the request was refused by content moderation.", [
      "queued",
      "running",
      "succeeded",
      "failed",
      "blocked",
      "canceled",
    ]),
    model: s.string("The model the job runs."),
    mode: s.string("The mode the job runs in."),
    provider: s.nullableString("The provider that ran or is running the job."),
    output: s.array(
      "The result files, empty until the job succeeded. Their URLs do not expire.",
      s.looseRequiredObject("A result file.", {
        url: s.url("The URL of the file."),
        content_type: s.string("The media type of the file."),
      }),
    ),
    error: s.nullable(
      s.looseRequiredObject("Why the job did not succeed.", {
        code: s.string("A stable error code."),
        message: s.string("A readable description of the failure."),
      }),
    ),
    estimated_cost_usd: s.number("The estimated cost in USD when the job was created."),
    metadata: s.record("Labels supplied when the job was created.", s.string("Label value.")),
    cost_usd: s.nullableNumber("The amount charged in USD, or null until it is known."),
  },
  { optional: ["mode", "provider", "metadata", "estimated_cost_usd", "cost_usd"] },
);

export const studiorouterActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_balance",
    operationType: "read",
    description: "Retrieve the prepaid USD balance of the Studio Router account behind the connected API key.",
    inputSchema: s.object("No input parameters are required.", {}),
    outputSchema: s.requiredObject("The Studio Router balance.", {
      balanceUsd: s.number("The balance available for new jobs."),
      heldUsd: s.number("The amount held by jobs that are still running."),
      spentUsd: s.number("The amount spent so far."),
      keyRemainingUsd: s.nullableNumber("What is left of the API key's own spending limit, or null when it has none."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description: "Search the Studio Router catalog of video, image and audio generation models. Free to call.",
    inputSchema: s.object(
      "Input for searching Studio Router models.",
      {
        query: s.nonEmptyString(
          "Words that must all appear in the model id, name, creator, description or modes, such as seedance or upscale.",
        ),
        type: mediaTypeSchema,
      },
      { optional: ["query", "type"] },
    ),
    outputSchema: s.requiredObject("Matching Studio Router models.", {
      models: s.array(
        "The models that match the search.",
        s.requiredObject("A Studio Router model.", {
          id: s.nonEmptyString("The model id used with get_model, estimate_cost and create_job."),
          name: s.string("The model display name."),
          creator: s.string("The company that made the model."),
          type: mediaTypeSchema,
          description: s.string("What the model does."),
          modes: s.stringArray("The modes the model supports, such as text, first_frame or image_edit."),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "get_model",
    operationType: "read",
    description:
      "Retrieve one Studio Router model with the inputs, options, allowed values, defaults, providers and current prices of each mode. Read it before building a job. Free to call.",
    inputSchema: s.requiredObject("Input for selecting a Studio Router model.", { model: modelIdSchema }),
    outputSchema: s.requiredObject("The Studio Router model.", {
      model: s.looseRequiredObject(
        "The model in the shape of the Studio Router model API.",
        {
          id: s.nonEmptyString("The model id."),
          notes: s.stringArray("How to use the model well, such as its prompt format."),
          modes: s.array(
            "The modes of the model.",
            s.looseRequiredObject(
              "A mode with its inputs, options, providers and prices.",
              {
                mode: s.string("The mode name."),
                inputs: s.array("The inputs the mode takes.", s.looseObject("An input with name, type and required.")),
                options: s.array(
                  "The options the mode takes.",
                  s.looseObject("An option with name, type, allowed values and default."),
                ),
                providers: s.array(
                  "The providers that serve the mode.",
                  s.looseObject("A provider with its limits and price."),
                ),
              },
              { optional: ["inputs", "options", "providers"] },
            ),
          ),
        },
        { optional: ["notes"] },
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "estimate_cost",
    operationType: "read",
    description:
      "Validate a Studio Router generation and estimate its cost in USD before creating it. Nothing is created or charged.",
    inputSchema: s.object("The generation to estimate.", generationProperties, { optional: generationOptional }),
    outputSchema: s.requiredObject("The estimate.", {
      estimate: s.looseRequiredObject(
        "The estimate in the shape of the Studio Router estimate API.",
        {
          model: s.string("The model id."),
          mode: s.string("The mode the generation would run in."),
          estimated_cost_usd: s.number("The estimated cost on the first provider."),
          hold_usd: s.number(
            "The balance the job would hold while it runs, which covers the most expensive provider it may try.",
          ),
          providers: s.array(
            "The providers that would be tried, in order.",
            s.looseObject("A provider with its estimated_cost_usd."),
          ),
          other_providers: s.array(
            "Other providers that could serve the request.",
            s.looseObject("A provider with its estimated_cost_usd."),
          ),
        },
        { optional: ["providers", "other_providers"] },
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "create_job",
    asyncLifecycle: jobLifecycle,
    followUpActions: [jobLifecycle.statusActionId],
    operationType: "write",
    description:
      "Create a Studio Router video, image or audio generation job and return it queued. The job is billed and cannot be canceled once created; call estimate_cost first for its price and poll get_job with its id for the result.",
    inputSchema: s.object(
      "The job to create.",
      {
        ...generationProperties,
        project: s.anyOf("Save the result to one or more projects. Omit to use the default project.", [
          projectSchema,
          s.array("Projects to save the result to.", projectSchema, {
            minItems: 1,
            maxItems: 10,
          }),
        ]),
        metadata: s.object(
          "Labels returned with the job and webhook notifications.",
          {},
          {
            additionalProperties: s.string("Label value.", { maxLength: 500 }),
            maxProperties: 50,
            propertyNames: s.string("Label name.", { minLength: 1, maxLength: 40 }),
          },
        ),
        webhookUrl: s.string("A public HTTPS URL that receives the job when it ends.", {
          format: "uri",
          pattern: "^https://",
        }),
        idempotencyKey: s.string(
          "A key that makes the request safe to repeat. Repeating a key returns the job it first created, even when the rest of the request differs, so use a new key for every new job. When the outcome of a call is unknown, retry with the same key. A random key is used when omitted.",
          { pattern: "^[!-~]{1,255}$" },
        ),
      },
      { optional: [...generationOptional, "project", "metadata", "webhookUrl", "idempotencyKey"] },
    ),
    outputSchema: s.requiredObject("The created job.", { job: jobSchema }),
  }),
  defineProviderAction(service, {
    name: "get_job",
    asyncLifecycle: jobLifecycle,
    operationType: "read",
    description: "Retrieve a Studio Router job with its status, cost and, once it succeeded, the URLs of its files.",
    inputSchema: s.object(
      "Input for selecting a Studio Router job.",
      {
        jobId: s.nonEmptyString("The job id returned by create_job."),
        waitSeconds: s.integer("How long to wait for the job to end before returning its current state.", {
          minimum: 0,
          maximum: 20,
          default: 0,
        }),
      },
      { optional: ["waitSeconds"] },
    ),
    outputSchema: s.requiredObject("The current state of the job.", { job: jobSchema }),
  }),
];
