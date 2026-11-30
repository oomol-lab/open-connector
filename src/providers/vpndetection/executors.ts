import type {
  CredentialValidationResult,
  CredentialValidators,
  ExecutionContext,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";

import { optionalRecord, optionalString, requiredString } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";

interface Context {
  apiKey?: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
}

const service = "vpndetection";
const vpndetectionApiBaseUrl = "https://api.vpndetection.io";
const validationIp = "8.8.8.8";

const invalidKeyMessages = new Set(["invalid API key", "API key revoked", "API key expired"]);

async function readLookupError(
  response: Response,
  validating: boolean,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const details = await readProviderErrorBody(response, service, signal);
  const record = optionalRecord(details);
  const lookupError = optionalString(record?.error);
  const message =
    lookupError ??
    optionalString(record?.message) ??
    optionalString(record?.rc) ??
    optionalString(details) ??
    `VPNDetection request failed (${response.status})`;
  const invalidKey = response.status === 401 && invalidKeyMessages.has(lookupError ?? "");
  return new ProviderRequestError(
    invalidKey && validating ? 400 : response.status,
    message,
    details,
    invalidKey
      ? validating
        ? "invalid_input"
        : "authorization_failed"
      : response.status === 401 || response.status === 403
        ? "provider_error"
        : undefined,
  );
}

async function lookupIp(ip: string, context: Context, validating: boolean): Promise<Record<string, unknown>> {
  return runProviderRequest({ signal: context.signal, label: service }, async (signal) => {
    const headers = new Headers({ accept: "application/json" });
    if (context.apiKey) {
      headers.set("authorization", `Bearer ${context.apiKey}`);
    }
    const response = await context.fetcher(`${vpndetectionApiBaseUrl}/${encodePathSegment(ip)}`, { headers, signal });
    if (!response.ok) {
      throw await readLookupError(response, validating, signal);
    }
    const body = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "VPNDetection returned invalid JSON.",
    });
    const result = requiredResponseRecord(body, "VPNDetection lookup response");
    requiredString(result.ip, "VPNDetection lookup response IP", providerResponseError);
    return result;
  });
}

const handlers: ProviderActionHandlers<
  typeof service,
  (input: Record<string, unknown>, context: Context) => Promise<unknown>
> = {
  async lookup_ip(input, context) {
    const ip = requiredString(input.ip, "ip", providerInputError);
    return lookupIp(ip, context, false);
  },
};

export const executors: ProviderExecutors = defineProviderExecutors({
  service,
  handlers,
  async createContext(context: ExecutionContext, fetcher: typeof fetch): Promise<Context> {
    const credential = await context.getCredential(service);
    return {
      apiKey: credential?.authType === "api_key" ? credential.apiKey : undefined,
      fetcher,
      signal: context.signal,
    };
  },
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: vpndetectionApiBaseUrl,
  auth: { type: "optional_api_key_header", name: "Authorization", prefix: "Bearer " },
  skipDnsValidation: true,
  defaultHeaders: { accept: "application/json" },
  readError: (response) => readLookupError(response, false),
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, options): Promise<CredentialValidationResult> {
    await lookupIp(
      validationIp,
      { apiKey: input.apiKey.trim(), fetcher: options.fetcher, signal: options.signal },
      true,
    );
    return {
      profile: { displayName: "VPNDetection API Key" },
      metadata: { apiBaseUrl: vpndetectionApiBaseUrl, validationEndpoint: `/${validationIp}` },
    };
  },
};
