import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "yir";
const jobLifecycle = {
  startActionId: "yir.create_job",
  statusActionId: "yir.get_job",
  cancelActionId: "yir.cancel_job",
};

const modelIdDescription =
  "The canonical Yir model id in creator/model form, such as openai/gpt-image-2, google/veo-3.1-fast-generate-001 or prodia/flux-fast-schnell.";
const kindSchema = s.stringEnum(
  "The media the job generates. audio covers music, sound effects and text to speech; the model decides which one.",
  ["image", "video", "audio", "3d"],
);
const jobRequestProperties = {
  kind: kindSchema,
  model: s.nonEmptyString(`The model id or alias. ${modelIdDescription} Use list_models to find one.`),
  input: s.looseRequiredObject(
    "The job input. Use {type: text, prompt} for text prompts, or {type: image, prompt, references: [{role: reference_image, url}]} for image references; get_model with view contract lists the input modes each model accepts.",
    { type: s.nonEmptyString("The input mode, such as text, image, reference or multiview.") },
  ),
  parameters: s.looseObject(
    "Generation parameters such as resolution, aspect_ratio, duration or n. get_model with view contract lists the allowed values and defaults; omitted parameters take the model default.",
  ),
  routing: s.looseObject(
    "Optional routing intent: preference (cost or speed), fallback (true lets Yir retry on another channel when an attempt fails), only (allowlist of channel ids) and fidelity (original, genuine or any).",
  ),
};
const jobRequestOptional = ["parameters", "routing"];

const jobSchema = s.looseRequiredObject(
  "A Yir job, in the shape of the Yir job API.",
  {
    id: s.nonEmptyString("The job id used with get_job and cancel_job."),
    status: s.string("The job status: queued, running, delivering, succeeded, failed or cancelled."),
    model: s.string("The canonical model id the job runs."),
    final_provider: s.string("The channel that produced the delivered result. Present only on succeeded jobs."),
    result: s.looseObject(
      "The delivered result. Once the job succeeded, files lists short-lived HTTPS URLs with media_type and expires_at.",
    ),
    billing: s.looseObject(
      "Billing facts. total_charged_by_yir is the USD charged so far; it is final when status is settled.",
    ),
    error: s.nullable(
      s.looseObject("The failure reason with a stable code, a message and whether retrying can help.", {
        code: s.string("A stable Yir error code, such as YIR_CONTENT_REJECTED."),
        message: s.string("A readable description of the failure."),
      }),
    ),
  },
  { optional: ["final_provider", "result", "billing"] },
);

export const yirActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_balance",
    operationType: "read",
    description: "Retrieve the USD wallet balance of the Yir account behind the connected API key.",
    inputSchema: s.object("No input parameters are required.", {}),
    outputSchema: s.requiredObject("The Yir wallet balance. Amounts are USD decimal strings.", {
      currency: s.string("The wallet currency, USD."),
      availableAmount: s.string("The balance available for new jobs. It can be negative after settlement."),
      heldAmount: s.string("The balance held by jobs that are still running."),
      totalAmount: s.string("The total balance."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description:
      "Search the Yir catalog of image, video, audio and 3D generation models by keyword or media kind. Free to call.",
    inputSchema: s.object(
      "Input for searching Yir models.",
      {
        query: s.nonEmptyString(
          "Words that must all appear in the model id, alias, name or description, such as seedance or flux.",
        ),
        kind: kindSchema,
        limit: s.integer("Maximum number of models to return.", { minimum: 1, maximum: 200, default: 50 }),
      },
      { optional: ["query", "kind", "limit"] },
    ),
    outputSchema: s.requiredObject("Matching Yir models.", {
      models: s.array(
        "The models that match the search.",
        s.requiredObject("A Yir model.", {
          id: s.nonEmptyString(modelIdDescription),
          aliases: s.stringArray("Short aliases accepted in place of the id."),
          name: s.string("The model display name."),
          description: s.string("What the model does."),
          operations: s.stringArray("The operations the model supports, such as generate_image or generate_video."),
          inputModes: s.stringArray("The input modes the model accepts, such as text, image or reference."),
        }),
      ),
      total: s.nonNegativeInteger("The number of models that matched before the limit was applied."),
    }),
  }),
  defineProviderAction(service, {
    name: "get_model",
    operationType: "read",
    description:
      "Retrieve one Yir model. The pricing view lists each specification with the availability of every channel that serves it and its price where one is published; the contract view lists the input modes, parameters, allowed values and defaults for building a job. Free to call.",
    inputSchema: s.object(
      "Input for selecting a Yir model.",
      {
        modelId: s.nonEmptyString(modelIdDescription),
        view: s.stringEnum("pricing for live channel prices, contract for the parameter contract.", [
          "pricing",
          "contract",
        ]),
      },
      { optional: ["view"] },
    ),
    outputSchema: s.requiredObject("The Yir model.", {
      model: s.looseObject(
        "The model in the shape of the Yir model API. The contract view returns the model object of the Yir model contract. In the pricing view, specifications[].channels[] carries provider_code and availability, plus amount_micros (USD millionths) when a price is published.",
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "quote_job",
    operationType: "read",
    description:
      "Estimate the cost of a Yir job before creating it and check that a channel can serve it. Nothing is charged. A quote applies no cost cap, so it cannot confirm that a maxCost passed to create_job fits.",
    inputSchema: s.object("The job to quote.", jobRequestProperties, { optional: jobRequestOptional }),
    outputSchema: s.requiredObject("The quote.", {
      quote: s.looseRequiredObject(
        "The quote in the shape of the Yir quote API.",
        {
          model: s.string("The canonical model id, also when the request used an alias."),
          operation: s.string("The operation, such as generate_image or generate_video."),
          currency: s.string("The quote currency, USD."),
          supply: s.looseRequiredObject("Whether any channel can serve the request now.", {
            available: s.boolean("True when at least one channel can serve the request."),
          }),
          expected_amount: s.string(
            "The USD estimate for the preferred channel. Omitted when no channel matches or the channel has no reliable estimate before generation. Fallback channels may cost more.",
          ),
        },
        { optional: ["expected_amount"] },
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "create_job",
    asyncLifecycle: jobLifecycle,
    operationType: "write",
    description:
      "Create a Yir image, video, audio or 3D generation job and return it queued. The job is billed; poll get_job with its id for the result. When an attempt fails and fallback is allowed, Yir retries on another eligible channel inside the same job.",
    inputSchema: s.object(
      "The job to create.",
      {
        ...jobRequestProperties,
        maxCost: s.string(
          "Optional cap on the total USD charge of the job across all attempts, as a decimal string such as 0.10. Channels whose estimate exceeds what remains of it are skipped, so a tight cap can leave no channel to fall back to.",
          { pattern: "^[0-9]{1,13}(\\.[0-9]{1,6})?$" },
        ),
        idempotencyKey: s.string(
          "A key that makes the request safe to repeat. The same key with the same request returns the original job; the same key with a different request is rejected. When the outcome of a call is unknown, retry with the original key and request. A random key is used when omitted, so two calls without a key can create two billed jobs.",
          { pattern: "^[!-~]{1,200}$" },
        ),
        webhookUrl: s.string("An HTTPS URL that receives the job when it finishes.", {
          format: "uri",
          pattern: "^https://",
        }),
      },
      { optional: [...jobRequestOptional, "maxCost", "idempotencyKey", "webhookUrl"] },
    ),
    outputSchema: s.requiredObject("The created job.", { job: jobSchema }),
  }),
  defineProviderAction(service, {
    name: "get_job",
    asyncLifecycle: jobLifecycle,
    operationType: "read",
    description: "Retrieve a Yir job with its status and, once it succeeded, the URLs of the generated files.",
    inputSchema: s.requiredObject("Input for selecting a Yir job.", {
      jobId: s.nonEmptyString("The job id returned by create_job."),
    }),
    outputSchema: s.requiredObject("The current state of the job.", { job: jobSchema }),
  }),
  defineProviderAction(service, {
    name: "cancel_job",
    asyncLifecycle: jobLifecycle,
    operationType: "destructive",
    description:
      "Cancel a Yir job. Before any channel starts it, nothing is charged; afterwards no further fallback attempts start, and attempts a channel already billed are still charged.",
    inputSchema: s.requiredObject("Input for selecting a Yir job.", {
      jobId: s.nonEmptyString("The job id returned by create_job."),
    }),
    outputSchema: s.requiredObject("The job after cancellation.", { job: jobSchema }),
  }),
];
