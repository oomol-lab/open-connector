import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { sha256Hex } from "../../core/aws-sigv4.ts";
import { compactObject, optionalBoolean, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerUserAgent,
  readProviderTextBody,
  parseProviderJsonBodyText,
  requiredResponseRecord,
  readProviderErrorBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "mailveri";
const apiBaseUrl = "https://api.mailveri.com";

type Handler = ProviderRuntimeHandler<ApiKeyProviderContext>;
type RequestContext = Pick<ApiKeyProviderContext, "apiKey" | "fetcher" | "signal">;

const mailveriActionHandlers: ProviderActionHandlers<"mailveri", Handler> = {
  async verify_email(input, context) {
    const email = requiredInputString(input.email, "email");
    const result = await mailveriRequest(context, {
      path: "/v1/verify-mail/",
      method: "POST",
      form: { mail: email },
    });
    const status = optionalString(result.status);
    if (!status) {
      throw new ProviderRequestError(502, "MailVeri verify_email returned no status", result);
    }
    return compactObject({
      status,
      email: optionalString(result.email) ?? optionalString(result.mail) ?? email,
      message: optionalString(result.message),
      quality_score: optionalInteger(result.quality_score),
      is_forwarding: optionalBoolean(result.is_forwarding),
      credits_used: optionalInteger(result.credits_used),
      balance: optionalInteger(result.balance),
    });
  },
  async get_balance(_input, context) {
    const result = await mailveriRequest(context, { path: "/v1/get-balance/", method: "GET" });
    const balance = optionalInteger(result.balance);
    if (balance === undefined) {
      throw new ProviderRequestError(502, "MailVeri get_balance returned no balance", result);
    }
    return compactObject({
      balance,
      message: optionalString(result.message),
      daily_limit: optionalInteger(result.daily_limit),
      daily_remaining: optionalInteger(result.daily_remaining),
      daily_used: optionalInteger(result.daily_used),
    });
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, mailveriActionHandlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    // The balance endpoint is free and unthrottled, so validating a key never spends credits.
    const balance = await mailveriRequest(
      { apiKey: input.apiKey, fetcher, signal },
      { path: "/v1/get-balance/", method: "GET" },
    );
    const remaining = optionalInteger(balance.balance);
    if (remaining === undefined) {
      throw new ProviderRequestError(502, "MailVeri get-balance returned no balance", balance);
    }
    return {
      profile: {
        accountId: `mailveri:api_key:${sha256Hex(input.apiKey).slice(0, 16)}`,
        displayName: "MailVeri API Key",
      },
      metadata: {
        apiBaseUrl,
        validationEndpoint: "/v1/get-balance/",
        balance: remaining,
      },
    };
  },
};

async function mailveriRequest(
  context: RequestContext,
  request: { path: string; method: "GET" | "POST"; form?: Record<string, string> },
): Promise<Record<string, unknown>> {
  const { response, payload } = await runProviderRequest(
    { signal: context.signal, label: "MailVeri" },
    async (signal) => {
      const headers = new Headers({
        "accept": "application/json",
        "authorization": `Bearer ${context.apiKey}`,
        "user-agent": providerUserAgent,
      });
      const formBody = request.form ? new URLSearchParams(request.form).toString() : undefined;
      if (formBody !== undefined) {
        headers.set("content-type", "application/x-www-form-urlencoded");
      }
      const response = await context.fetcher(new URL(request.path, apiBaseUrl).toString(), {
        method: request.method,
        headers,
        body: formBody,
        signal,
      });
      const payload = response.ok
        ? parseProviderJsonBodyText(await readProviderTextBody(response, "MailVeri response", undefined, signal), {
            emptyBody: null,
            invalidJsonMessage: "MailVeri returned an invalid JSON response",
          })
        : await readProviderErrorBody(response, "MailVeri", signal);
      return { response, payload };
    },
  );

  if (!response.ok) {
    throw createMailveriHttpError(response, payload);
  }

  const record = requiredResponseRecord(payload, "MailVeri response");

  // MailVeri reports request-level failures with HTTP 200 and a non-zero `error` code.
  const errorCode = optionalInteger(record.error) ?? 0;
  if (errorCode !== 0) {
    throw createMailveriEnvelopeError(errorCode, record);
  }

  return record;
}

function createMailveriHttpError(response: Response, payload: unknown): ProviderRequestError {
  const message = extractMailveriMessage(payload) ?? `MailVeri request failed with HTTP ${response.status}`;
  const details = withRetryAfterSeconds(response, payload);
  if (response.status === 429) {
    return new ProviderRequestError(429, message, details, "rate_limited");
  }
  if (response.status === 401 || response.status === 403) {
    // Disabled accounts also return 403; the response does not prove that replacing the key helps.
    return new ProviderRequestError(response.status, message, details, "provider_error");
  }
  if (response.status >= 500) {
    return new ProviderRequestError(502, message, details);
  }
  return new ProviderRequestError(response.status, message, details);
}

function createMailveriEnvelopeError(errorCode: number, record: Record<string, unknown>): ProviderRequestError {
  const message = optionalString(record.message) ?? `MailVeri request failed with error code ${errorCode}`;
  if (errorCode === 2) {
    // Error 2 on a verification means the account has no credits left.
    return new ProviderRequestError(402, message, record, "insufficient_credit");
  }
  if (errorCode === 1 || errorCode === 3) {
    // 1: missing required parameter, 3: wrong email syntax.
    return new ProviderRequestError(400, message, record);
  }
  return new ProviderRequestError(502, message, record);
}

function extractMailveriMessage(payload: unknown): string | undefined {
  if (typeof payload === "string") {
    return payload.trim() || undefined;
  }
  const record = optionalRecord(payload);
  return optionalString(record?.message) ?? optionalString(record?.error);
}
