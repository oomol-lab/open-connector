import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderActionHandlers, ApiKeyProviderContext } from "../provider-executors.ts";

import { compactObject, optionalRecord } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorBody,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "writer";
const writerApiBaseUrl = "https://api.writer.com";

type WriterRequestMode = "validate" | "execute";
type WriterActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface WriterRequestInput {
  method?: "GET" | "POST";
  path: string;
  body?: Record<string, unknown>;
  mode: WriterRequestMode;
}

const writerActionHandlers: ProviderActionHandlers<"writer", WriterActionHandler> = {
  list_models(_input, context) {
    return writerRequest(context, {
      path: "/v1/models",
      mode: "execute",
    });
  },
  create_chat_completion(input, context) {
    assertStreamingDisabled(input);
    return writerRequest(context, {
      method: "POST",
      path: "/v1/chat",
      body: compactObject(input) as Record<string, unknown>,
      mode: "execute",
    });
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, writerActionHandlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: writerApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
  customizeRequest({ headers }) {
    headers.set("accept", "application/json");
  },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const payload = await writerRequest(
      {
        apiKey: input.apiKey,
        fetcher,
        signal,
      },
      {
        path: "/v1/models",
        mode: "validate",
      },
    );
    const models = optionalModelArray(optionalRecord(payload)?.models);

    return {
      profile: {
        accountId: "writer-api-key",
        displayName: "Writer API Key",
      },
      metadata: {
        validationEndpoint: "/v1/models",
        availableModels: models.map((model) => model.id).filter((model): model is string => typeof model === "string"),
      },
    };
  },
};

async function writerRequest(context: ApiKeyProviderContext, input: WriterRequestInput): Promise<unknown> {
  const apiKey = context.apiKey.trim();
  if (!apiKey) {
    throw new ProviderRequestError(400, "writer apiKey is required");
  }

  return runProviderRequest({ label: "Writer", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(`${writerApiBaseUrl}${input.path}`, {
      method: input.method ?? "GET",
      headers: writerHeaders(apiKey),
      body: input.body ? JSON.stringify(input.body) : undefined,
      signal,
    });

    if (!response.ok) {
      throw await createWriterError(response, input.mode, signal);
    }

    return response.json() as Promise<unknown>;
  });
}

function writerHeaders(apiKey: string): Record<string, string> {
  return {
    "authorization": `Bearer ${apiKey}`,
    "accept": "application/json",
    "content-type": "application/json",
    "user-agent": providerUserAgent,
  };
}

function assertStreamingDisabled(input: Record<string, unknown>): void {
  if (input.stream === true) {
    throw new ProviderRequestError(400, "stream=true is not supported by connector actions");
  }
}

async function createWriterError(
  response: Response,
  mode: WriterRequestMode,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const error = await readWriterError(response, signal);
  const details = withRetryAfterSeconds(response, error);

  if (response.status === 429) {
    return new ProviderRequestError(429, error.message, details);
  }
  if (mode === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, error.message, details);
  }
  if (mode === "execute" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(response.status, error.message, details);
  }
  if (response.status === 400 || response.status === 422) {
    return new ProviderRequestError(400, error.message, details);
  }

  return new ProviderRequestError(response.status, error.message, details);
}

async function readWriterError(response: Response, signal: AbortSignal): Promise<{ type: string; message: string }> {
  const payload = optionalRecord(await readProviderErrorBody(response, "Writer", signal));
  if (!payload) {
    return {
      type: "provider_error",
      message: `Writer API request failed with HTTP ${response.status}`,
    };
  }

  const descriptions = Array.isArray(payload.errors)
    ? payload.errors
        .map((item) => optionalRecord(item)?.description)
        .filter((description): description is string => typeof description === "string")
    : [];
  const nestedMessage = optionalRecord(payload.error)?.message;
  const message =
    descriptions.length > 0
      ? descriptions.join("; ")
      : typeof payload.message === "string"
        ? payload.message
        : typeof nestedMessage === "string"
          ? nestedMessage
          : `Writer API request failed with HTTP ${response.status}`;

  return {
    type: typeof payload.tpe === "string" ? payload.tpe : "provider_error",
    message,
  };
}

function optionalModelArray(value: unknown): Array<{ id?: unknown }> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is { id?: unknown } => typeof item === "object" && item !== null);
}
