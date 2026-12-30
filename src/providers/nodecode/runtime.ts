import type { CredentialValidationResult, ProviderExecutors } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";
import type { ProviderTransitFile } from "../provider-files.ts";

import { base64Bytes, optionalRecord, optionalString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  createProviderRetryDetails,
  parseProviderJsonBodyText,
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  readRetryAfterSeconds,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
} from "../provider-runtime.ts";

export const nodecodeApiBaseUrl = "https://api.nodecode.ai/v1";
/** A completion or an image can take far longer than the shared 30-second budget. */
export const nodecodeInferenceTimeoutMs = 300_000;
/** Images arrive as base64 in the JSON body. Four incompressible 2048x2048 PNGs stay below this. */
const imageResponseMaxBytes = 72 * 1024 * 1024;

type NodecodeActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface NodecodeRequestOptions {
  path: string;
  /** Sent as a JSON POST when present; the request is a GET otherwise. */
  body?: Record<string, unknown>;
  mode?: "validate" | "execute";
  timeoutMs?: number;
  maxBytes?: number;
  context: ApiKeyProviderContext;
}

const nodecodeActionHandlers: ProviderActionHandlers<"nodecode", NodecodeActionHandler> = {
  list_models: listModels,
  create_chat_completion: createChatCompletion,
  classify,
  generate_image: generateImage,
  get_usage: (_input, context) => getUsage(context),
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors("nodecode", nodecodeActionHandlers);

/** The model list is public, so the key is checked against the usage endpoint, which bills nothing. */
export async function validateNodecodeCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  await getUsage({ apiKey, fetcher, signal }, "validate");

  return {
    profile: { displayName: "Nodecode API Key" },
    metadata: { validationEndpoint: "/v1/usage" },
  };
}

async function listModels(_input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const payload = requiredResponseRecord(await nodecodeRequest({ path: "/models", context }), "Nodecode model list");
  if (!Array.isArray(payload.data)) {
    throw providerResponseError("Nodecode model list must include a data array");
  }
  return payload;
}

async function createChatCompletion(
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<Record<string, unknown>> {
  if (input.stream === true) {
    throw providerInputError("stream=true is not supported by connector actions");
  }
  const completion = requiredResponseRecord(
    await nodecodeRequest({
      path: "/chat/completions",
      body: input,
      timeoutMs: nodecodeInferenceTimeoutMs,
      context,
    }),
    "Nodecode chat completion",
  );
  if (!Array.isArray(completion.choices)) {
    throw providerResponseError("Nodecode chat completion must include a choices array");
  }
  return completion;
}

/** Decide v1 takes its question and gives its answer as JSON in the message text of a chat completion. */
async function classify(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const content = JSON.stringify({ state: input.state, questions: input.questions });
  const completion = await createChatCompletion(
    { model: "nodecode-decide-v1", messages: [{ role: "user", content }] },
    context,
  );
  const [choice] = completion.choices as unknown[];
  const text = requiredResponseString(
    optionalRecord(optionalRecord(choice)?.message)?.content,
    "Nodecode classifier answer",
  );
  const reply = parseProviderJsonBodyText(text, {
    emptyBody: undefined,
    invalidJsonMessage: "Nodecode classifier returned invalid JSON",
  });
  return { answers: requiredResponseRecord(optionalRecord(reply)?.answers, "Nodecode classifier answers") };
}

async function generateImage(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const { transitFiles } = context;
  if (!transitFiles) {
    throw new ProviderRequestError(400, "Transit file storage is not enabled.");
  }
  const payload = requiredResponseRecord(
    await nodecodeRequest({
      path: "/images/generations",
      body: { ...input, model: "nodecode-image-v1" },
      timeoutMs: nodecodeInferenceTimeoutMs,
      maxBytes: imageResponseMaxBytes,
      context,
    }),
    "Nodecode image response",
  );
  if (!Array.isArray(payload.data) || payload.data.length === 0) {
    throw providerResponseError("Nodecode image response must include images");
  }
  const files = payload.data.map((image: unknown, index) => {
    const bytes = base64Bytes(optionalRecord(image)?.b64_json, "Nodecode image", providerResponseError);
    return new File([bytes], `nodecode-${index + 1}.png`, { type: "image/png" });
  });
  const images: ProviderTransitFile[] = [];
  for (const file of files) {
    try {
      images.push(await transitFiles.create(file));
    } catch {
      throw providerResponseError("Nodecode generated the images, but they could not be stored");
    }
  }
  return { images };
}

async function getUsage(context: ApiKeyProviderContext, mode?: "validate"): Promise<unknown> {
  return requiredResponseRecord(await nodecodeRequest({ path: "/usage", mode, context }), "Nodecode usage");
}

async function nodecodeRequest(options: NodecodeRequestOptions): Promise<unknown> {
  const { context, timeoutMs } = options;
  return runProviderRequest({ label: "Nodecode", signal: context.signal, timeoutMs }, async (signal) => {
    const headers = new Headers({
      "accept": "application/json",
      "authorization": `Bearer ${context.apiKey}`,
      "user-agent": providerUserAgent,
    });
    const init: RequestInit = { headers, signal };
    if (options.body) {
      init.method = "POST";
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(options.body);
    }

    const response = await context.fetcher(`${nodecodeApiBaseUrl}${options.path}`, init);
    if (!response.ok) {
      const payload = await readProviderErrorBody(response, "Nodecode", signal);
      throw mapNodecodeError(response, payload, options.mode ?? "execute");
    }
    return readProviderJsonBody(response, {
      emptyBody: undefined,
      invalidJsonMessage: "Nodecode returned invalid JSON",
      maxBytes: options.maxBytes,
    });
  });
}

/** Nodecode reports failures as `{ error: { type, message, code } }`. */
function mapNodecodeError(response: Response, payload: unknown, mode: "validate" | "execute"): ProviderRequestError {
  const message =
    optionalString(optionalRecord(optionalRecord(payload)?.error)?.message) ??
    `Nodecode request failed with status ${response.status}`;
  const details = createProviderRetryDetails(payload, readRetryAfterSeconds(response.headers));
  if (mode === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, details);
  }
  return new ProviderRequestError(response.status, message, details);
}
