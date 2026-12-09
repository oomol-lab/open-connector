import type { CredentialValidationResult, ProviderExecutors } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  looseArray,
  optionalInteger,
  optionalRawString,
  optionalRecord,
  optionalString,
  optionalStringArray,
  requiredBoolean,
  requiredRecord,
} from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  createProviderRetryDetails,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  readRetryAfterSeconds,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
} from "../provider-runtime.ts";

export const yirApiBaseUrl = "https://gateway.yir.ai";

const balancePath = "/v1/balance";
const defaultModelLimit = 50;
// Canonical model ids are creator/model with lower-case segments.
const modelIdPattern = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
// Idempotency keys travel in a header, so they must be printable ASCII without spaces.
const idempotencyKeyPattern = /^[!-~]{1,200}$/;

const generationPaths = new Map([
  ["image", "/v1/images"],
  ["video", "/v1/videos"],
  ["audio", "/v1/audio"],
  ["3d", "/v1/3d"],
]);

const operationsByKind = new Map([
  ["image", ["generate_image"]],
  ["video", ["generate_video"]],
  ["audio", ["generate_music", "generate_sound_effect", "generate_speech"]],
  ["3d", ["generate_3d"]],
]);

// Yir error codes that carry a meaning the runtime can express; any other client error is an input error.
const errorStatusByCode = new Map([
  ["YIR_UNAUTHORIZED", 401],
  ["YIR_INSUFFICIENT_BALANCE", 402],
  ["YIR_SPEND_LIMIT_EXCEEDED", 402],
  ["YIR_JOB_NOT_FOUND", 404],
  ["YIR_MODEL_NOT_FOUND", 404],
  ["YIR_FILE_NOT_FOUND", 404],
  ["YIR_RATE_LIMITED", 429],
]);

type YirActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;
type YirRequestMode = "validate" | "execute";

interface YirRequestOptions {
  method?: "GET" | "POST";
  path: string;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
  mode?: YirRequestMode;
  context: ApiKeyProviderContext;
}

const yirActionHandlers: ProviderActionHandlers<"yir", YirActionHandler> = {
  get_balance(_input, context) {
    return getBalance(context);
  },
  list_models: listModels,
  get_model: getModel,
  quote_job: quoteJob,
  create_job: createJob,
  get_job: getJob,
  cancel_job: cancelJob,
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors("yir", yirActionHandlers);

export async function validateYirCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  readBalance(await yirRequest({ path: balancePath, mode: "validate", context: { apiKey, fetcher, signal } }));

  return {
    profile: { accountId: "yir-api-key", displayName: "Yir API Key" },
    metadata: { validationEndpoint: balancePath },
  };
}

async function getBalance(context: ApiKeyProviderContext): Promise<unknown> {
  return readBalance(await yirRequest({ path: balancePath, context }));
}

function readBalance(payload: unknown): Record<string, string> {
  const balance = requiredResponseRecord(payload, "Yir balance response");
  return {
    currency: requiredResponseString(balance.currency, "Yir balance currency"),
    availableAmount: requiredResponseString(balance.available_amount, "Yir balance available_amount"),
    heldAmount: requiredResponseString(balance.held_amount, "Yir balance held_amount"),
    totalAmount: requiredResponseString(balance.total_amount, "Yir balance total_amount"),
  };
}

async function listModels(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const words = (optionalString(input.query) ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const kind = optionalString(input.kind);
  const kindOperations = kind ? readKindValue(operationsByKind, kind) : undefined;
  const limit = optionalInteger(input.limit) ?? defaultModelLimit;

  const catalog = requiredResponseRecord(
    await yirRequest({ path: "/v1/models?include=parameters", context }),
    "Yir model catalog",
  );
  if (!Array.isArray(catalog.models)) {
    throw providerResponseError("Yir model catalog must include a models array");
  }
  const models = catalog.models.flatMap((item) => {
    // Entries without an id cannot be looked up or used in a job, so they are left out.
    const model = optionalRecord(item);
    const id = optionalString(model?.id);
    return model && id ? [summarizeModel(id, model)] : [];
  });
  const matches = models.filter((model) => {
    if (kindOperations && !model.operations.some((operation) => kindOperations.includes(operation))) {
      return false;
    }
    const haystack = `${model.id} ${model.aliases.join(" ")} ${model.name} ${model.description}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });

  return { models: matches.slice(0, limit), total: matches.length };
}

async function getModel(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const modelId = requiredInputString(input.modelId, "modelId");
  if (!modelIdPattern.test(modelId)) {
    throw providerInputError("modelId must be a canonical Yir model id such as openai/gpt-image-2");
  }
  if (optionalString(input.view) === "contract") {
    // The contract view wraps the model in {schema_version, schema_ref, version, model}.
    const contract = requiredResponseRecord(
      await yirRequest({ path: `/v1/models/${modelId}?view=contract`, context }),
      "Yir model contract response",
    );
    return { model: requiredResponseRecord(contract.model, "Yir model contract model") };
  }
  const model = requiredResponseRecord(
    await yirRequest({ path: `/v1/models/${modelId}`, context }),
    "Yir model response",
  );
  return { model };
}

async function quoteJob(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const basePath = readKindValue(generationPaths, input.kind);
  const quote = requiredResponseRecord(
    await yirRequest({ method: "POST", path: `${basePath}/quotes`, body: buildJobRequest(input), context }),
    "Yir quote response",
  );
  requiredResponseString(quote.model, "Yir quote model");
  requiredResponseString(quote.operation, "Yir quote operation");
  requiredResponseString(quote.currency, "Yir quote currency");
  const supply = requiredResponseRecord(quote.supply, "Yir quote supply");
  requiredBoolean(supply.available, "Yir quote supply.available", providerResponseError);
  return { quote };
}

async function createJob(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const basePath = readKindValue(generationPaths, input.kind);
  const idempotencyKey = readIdempotencyKey(input.idempotencyKey);
  const body = buildJobRequest(input);
  body.max_cost = optionalString(input.maxCost);
  body.webhook_url = optionalString(input.webhookUrl);
  const payload = await yirRequest({
    method: "POST",
    path: `${basePath}/generations`,
    body,
    headers: { "idempotency-key": idempotencyKey },
    context,
  });
  return { job: readJob(payload) };
}

async function getJob(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  return { job: readJob(await yirRequest({ path: `/v1/jobs/${readJobId(input.jobId)}`, context })) };
}

async function cancelJob(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  return {
    job: readJob(await yirRequest({ method: "POST", path: `/v1/jobs/${readJobId(input.jobId)}/cancel`, context })),
  };
}

function buildJobRequest(input: Record<string, unknown>): Record<string, unknown> {
  return {
    model: requiredInputString(input.model, "model"),
    input: requiredRecord(input.input, "input", providerInputError),
    parameters: optionalRecord(input.parameters) ?? {},
    routing: optionalRecord(input.routing),
  };
}

// Yir requires an idempotency key on every submission; only an omitted key is replaced by a random one,
// so a caller retrying with the same explicit key can never create a second billed job.
function readIdempotencyKey(value: unknown): string {
  if (value === undefined) {
    return crypto.randomUUID();
  }
  const key = optionalRawString(value);
  if (key === undefined || !idempotencyKeyPattern.test(key)) {
    throw providerInputError("idempotencyKey must be 1 to 200 printable ASCII characters without spaces");
  }
  return key;
}

function summarizeModel(id: string, model: Record<string, unknown>) {
  const locales = optionalRecord(model.locales);
  const locale = optionalRecord(locales?.en) ?? optionalRecord(Object.values(locales ?? {})[0]);
  const operations = looseArray(model.operations).flatMap((item) => {
    const operation = optionalRecord(item);
    return operation ? [operation] : [];
  });
  return {
    id,
    aliases: optionalStringArray(model.aliases) ?? [],
    name: optionalString(locale?.label) ?? "",
    description: optionalString(locale?.description) ?? "",
    operations: unique(operations.flatMap((operation) => optionalString(operation.operation) ?? [])),
    inputModes: unique(operations.flatMap((operation) => optionalStringArray(operation.input_modes) ?? [])),
  };
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function readKindValue<T>(values: Map<string, T>, kind: unknown): T {
  const value = values.get(requiredInputString(kind, "kind"));
  if (value === undefined) {
    throw providerInputError("kind must be one of image, video, audio or 3d");
  }
  return value;
}

function readJobId(value: unknown): string {
  const jobId = requiredInputString(value, "jobId");
  if (/^\.+$/.test(jobId)) {
    throw providerInputError("jobId must be a job id returned by create_job");
  }
  return encodePathSegment(jobId);
}

function readJob(value: unknown): Record<string, unknown> {
  const job = requiredResponseRecord(value, "Yir job response");
  requiredResponseString(job.id, "Yir job id");
  requiredResponseString(job.status, "Yir job status");
  requiredResponseString(job.model, "Yir job model");
  if (job.error !== null) {
    requiredResponseRecord(job.error, "Yir job error");
  }
  return job;
}

async function yirRequest(options: YirRequestOptions): Promise<unknown> {
  return runProviderRequest({ label: "Yir", signal: options.context.signal }, async (signal) => {
    const headers = new Headers({
      "accept": "application/json",
      "authorization": `Bearer ${options.context.apiKey}`,
      "user-agent": providerUserAgent,
      ...options.headers,
    });
    const init: RequestInit = { method: options.method ?? "GET", headers, signal };
    if (options.body) {
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(options.body);
    }

    const response = await options.context.fetcher(new URL(options.path, yirApiBaseUrl), init);
    if (!response.ok) {
      const payload = await readProviderErrorBody(response, "Yir", signal);
      throw mapYirError(response, payload, options.mode ?? "execute");
    }
    return readProviderJsonBody(response, { emptyBody: undefined, invalidJsonMessage: "Yir returned invalid JSON" });
  });
}

// Errors arrive as {error: {code, message, retryable, action?, details?}, request_id}; the whole envelope is kept
// as details so request_id stays available for support requests.
function mapYirError(response: Response, payload: unknown, mode: YirRequestMode): ProviderRequestError {
  const error = optionalRecord(optionalRecord(payload)?.error);
  const code = optionalString(error?.code);
  const message = optionalString(error?.message) ?? `Yir request failed with status ${response.status}`;
  const fullMessage = code ? `${code}: ${message}` : message;
  // Rate limits, paused accounts and temporarily unavailable routes can carry Retry-After.
  const details = createProviderRetryDetails(payload, readRetryAfterSeconds(response.headers));

  // Without a known code, server errors and rate limits keep their status; other client errors are input errors.
  const mapped =
    (code ? errorStatusByCode.get(code) : undefined) ??
    (response.status >= 500 || response.status === 429 ? response.status : 400);
  if (mapped === 401 && mode === "validate") {
    return new ProviderRequestError(400, fullMessage, details);
  }
  if (mapped === 402) {
    return new ProviderRequestError(402, fullMessage, details, "insufficient_credit");
  }
  return new ProviderRequestError(mapped, fullMessage, details);
}
