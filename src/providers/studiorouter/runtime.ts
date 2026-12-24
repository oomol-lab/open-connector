import type { CredentialValidationResult, ProviderExecutors } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalNumber,
  optionalRawString,
  optionalRecord,
  optionalString,
  requiredNumber,
} from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  createProviderRetryDetails,
  encodeNonDotPathSegment,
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

export const studiorouterApiBaseUrl = "https://api.studiorouter.com";

const balancePath = "/v1/balance";

type StudiorouterActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface StudiorouterRequestOptions {
  path: string;
  /** Sent as a JSON POST when present; the request is a GET otherwise. */
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
  mode?: "validate" | "execute";
  context: ApiKeyProviderContext;
}

const studiorouterActionHandlers: ProviderActionHandlers<"studiorouter", StudiorouterActionHandler> = {
  get_balance: getBalance,
  list_models: listModels,
  get_model: getModel,
  estimate_cost: estimateCost,
  create_job: createJob,
  get_job: getJob,
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors("studiorouter", studiorouterActionHandlers);

/** Checks the key against the balance: the model catalog is public, so it would accept any key. */
export async function validateStudiorouterCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  readBalance(await studiorouterRequest({ path: balancePath, mode: "validate", context: { apiKey, fetcher, signal } }));

  return {
    // The API reports no account identity, so none is claimed here.
    profile: { displayName: "Studio Router API Key" },
    metadata: { validationEndpoint: balancePath },
  };
}

async function getBalance(_input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  return readBalance(await studiorouterRequest({ path: balancePath, context }));
}

function readBalance(payload: unknown) {
  const balance = requiredResponseRecord(payload, "Studio Router balance response");
  return {
    balanceUsd: requiredNumber(balance.balance_usd, "Studio Router balance_usd", providerResponseError),
    heldUsd: requiredNumber(balance.held_usd, "Studio Router held_usd", providerResponseError),
    spentUsd: requiredNumber(balance.spent_usd, "Studio Router spent_usd", providerResponseError),
    keyRemainingUsd: optionalNumber(optionalRecord(balance.key)?.remaining_usd) ?? null,
  };
}

async function listModels(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const words = (optionalString(input.query) ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const type = optionalString(input.type);
  const path = type ? `/v1/models?type=${encodeURIComponent(type)}` : "/v1/models";
  const catalog = requiredResponseRecord(await studiorouterRequest({ path, context }), "Studio Router model catalog");
  if (!Array.isArray(catalog.data)) {
    throw providerResponseError("Studio Router model catalog must include a data array");
  }

  const models = catalog.data.map(summarizeModel).filter((model) => {
    const haystack =
      `${model.id} ${model.name} ${model.creator} ${model.description} ${model.modes.join(" ")}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  return { models };
}

function summarizeModel(value: unknown) {
  const model = requiredResponseRecord(value, "Studio Router model");
  return {
    id: requiredResponseString(model.id, "Studio Router model id"),
    name: optionalString(model.name) ?? "",
    creator: optionalString(model.creator) ?? "",
    type: requiredResponseString(model.type, "Studio Router model type"),
    description: optionalString(model.description) ?? "",
    modes: looseArray(model.modes).flatMap((item) => optionalString(optionalRecord(item)?.mode) ?? []),
  };
}

async function getModel(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const id = encodeNonDotPathSegment(requiredInputString(input.model, "model"));
  const model = requiredResponseRecord(
    await studiorouterRequest({ path: `/v1/models/${id}`, context }),
    "Studio Router model response",
  );
  requiredResponseString(model.id, "Studio Router model id");
  return { model };
}

async function estimateCost(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const estimate = requiredResponseRecord(
    await studiorouterRequest({ path: "/v1/estimate", body: buildGenerationRequest(input), context }),
    "Studio Router estimate response",
  );
  requiredNumber(estimate.estimated_cost_usd, "Studio Router estimated_cost_usd", providerResponseError);
  requiredNumber(estimate.hold_usd, "Studio Router hold_usd", providerResponseError);
  return { estimate };
}

async function createJob(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const idempotencyKey = optionalRawString(input.idempotencyKey) ?? crypto.randomUUID();
  const body = buildGenerationRequest(input);
  body.project = optionalString(input.project);
  body.webhook_url = optionalString(input.webhookUrl);
  try {
    const payload = await studiorouterRequest({
      path: "/v1/generations",
      body,
      headers: { "idempotency-key": idempotencyKey },
      context,
    });
    return { job: readJob(payload) };
  } catch (error) {
    // A timeout, a lost connection or a server error leaves open whether the billed job exists. The key has to
    // reach the caller, also when it was generated here, because only the same key makes a retry safe.
    if (error instanceof ProviderRequestError && error.status >= 500) {
      throw new ProviderRequestError(
        error.status,
        `${error.message} (the job may exist; retry the same request with idempotencyKey ${idempotencyKey} to avoid creating a second one)`,
        { ...optionalRecord(error.details), idempotencyKey },
      );
    }
    throw error;
  }
}

async function getJob(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const id = encodeNonDotPathSegment(requiredInputString(input.jobId, "jobId"));
  const wait = optionalInteger(input.waitSeconds) ?? 0;
  return { job: readJob(await studiorouterRequest({ path: `/v1/jobs/${id}?wait=${wait}`, context })) };
}

function buildGenerationRequest(input: Record<string, unknown>): Record<string, unknown> {
  return {
    model: requiredInputString(input.model, "model"),
    prompt: optionalString(input.prompt),
    mode: optionalString(input.mode),
    // The estimate endpoint recognizes a request of this shape by its inputs or options, so both are always sent.
    inputs: optionalRecord(input.inputs) ?? {},
    options: optionalRecord(input.options) ?? {},
    provider: optionalString(input.provider),
    fallback: optionalBoolean(input.fallback),
  };
}

function readJob(value: unknown): Record<string, unknown> {
  const job = requiredResponseRecord(value, "Studio Router job response");
  requiredResponseString(job.id, "Studio Router job id");
  requiredResponseString(job.status, "Studio Router job status");
  requiredResponseString(job.model, "Studio Router job model");
  if (!Array.isArray(job.output)) {
    throw providerResponseError("Studio Router job must include an output array");
  }
  return job;
}

async function studiorouterRequest(options: StudiorouterRequestOptions): Promise<unknown> {
  return runProviderRequest({ label: "Studio Router", signal: options.context.signal }, async (signal) => {
    const headers = new Headers({
      "accept": "application/json",
      "authorization": `Bearer ${options.context.apiKey}`,
      "user-agent": providerUserAgent,
      ...options.headers,
    });
    const init: RequestInit = { headers, signal };
    if (options.body) {
      init.method = "POST";
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(options.body);
    }

    const response = await options.context.fetcher(new URL(options.path, studiorouterApiBaseUrl), init);
    if (!response.ok) {
      const payload = await readProviderErrorBody(response, "Studio Router", signal);
      throw mapStudiorouterError(response, payload, options.mode ?? "execute");
    }
    return readProviderJsonBody(response, {
      emptyBody: undefined,
      invalidJsonMessage: "Studio Router returned invalid JSON",
    });
  });
}

/** Errors arrive as `{ error: { code, message, param? } }`. */
function mapStudiorouterError(
  response: Response,
  payload: unknown,
  mode: "validate" | "execute",
): ProviderRequestError {
  const error = optionalRecord(optionalRecord(payload)?.error);
  const code = optionalString(error?.code);
  const message = optionalString(error?.message) ?? `Studio Router request failed with status ${response.status}`;
  const fullMessage = code ? `${code}: ${message}` : message;
  const details = createProviderRetryDetails(payload, readRetryAfterSeconds(response.headers));

  // An empty balance and a key that reached its own spending limit both need the user to raise a budget.
  if (response.status === 402 || code === "key_spend_limit") {
    return new ProviderRequestError(402, fullMessage, details, "insufficient_credit");
  }
  if (mode === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, fullMessage, details);
  }
  // An invalid key is always a 401. A 403 is about the account, so connecting again would not help.
  if (response.status === 403) {
    return new ProviderRequestError(403, fullMessage, details, "provider_error");
  }
  return new ProviderRequestError(response.status, fullMessage, details);
}
