import type {
  CredentialValidationResult,
  CredentialValidators,
  ExecutionContext,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../../core/types.ts";
import type { WeKnoraContext } from "./runtime.ts";

import { optionalString } from "../../core/cast.ts";
import { isPrivateNetworkAccessAllowed } from "../../core/request.ts";
import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { createProviderFetch, ProviderRequestError } from "../provider-runtime.ts";
import { validateWeKnoraCredential } from "./credentials.ts";
import { weknoraActionHandlers } from "./handlers.ts";
import {
  applyWeKnoraExternalUserHeaders,
  createWeKnoraContext,
  normalizeWeKnoraApiBaseUrl,
  readWeKnoraError,
  resolveWeKnoraExternalUserConfig,
} from "./runtime.ts";

const service = "weknora";

export const executors: ProviderExecutors = defineProviderExecutors<WeKnoraContext>({
  service,
  handlers: weknoraActionHandlers,
  async createContext(context: ExecutionContext, fetcher: typeof fetch): Promise<WeKnoraContext> {
    const credential = await requireApiKeyCredential(context, service);
    return createWeKnoraContext(
      credential.values,
      credential.apiKey,
      fetcher,
      context.signal,
      context.transitFiles,
      credential.metadata,
    );
  },
  fallbackMessage: "WeKnora request failed",
  allowPrivateNetwork: isPrivateNetworkAccessAllowed,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: async (context) => {
    const credential = await requireApiKeyCredential(context, service);
    const value =
      optionalString(credential.metadata.apiBaseUrl) ??
      optionalString(credential.metadata.baseUrl) ??
      optionalString(credential.values.baseUrl);
    if (!value) {
      throw new ProviderRequestError(500, "weknora connection is missing baseUrl metadata");
    }
    return normalizeWeKnoraApiBaseUrl(value);
  },
  auth: {
    type: "credential_headers",
    headers: [
      { name: "x-api-key", source: { type: "api_key" } },
      { name: "x-tenant-id", source: { type: "credential_value", name: "tenantId" }, optional: true },
    ],
  },
  defaultHeaders: { accept: "application/json" },
  sensitiveHeaders: ["x-external-user-token", "x-external-user-id"],
  async customizeRequest({ context, headers, credential }) {
    const resolved = credential?.authType === "api_key" ? credential : await requireApiKeyCredential(context, service);
    const principal = resolveWeKnoraExternalUserConfig(resolved.values, resolved.metadata);
    await applyWeKnoraExternalUserHeaders(headers, principal);
  },
  readError: (response) => readWeKnoraError(response, "proxy"),
  allowPrivateNetwork: isPrivateNetworkAccessAllowed,
});

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }): Promise<CredentialValidationResult> {
    // Re-guard the shared validator fetcher with WeKnora's private-network
    // opt-in so validating a private baseUrl works when the deployment allows it.
    const guardedFetcher = createProviderFetch({
      fetch: fetcher,
      allowPrivateNetwork: isPrivateNetworkAccessAllowed,
    });
    return validateWeKnoraCredential(input.values, input.apiKey, guardedFetcher, signal);
  },
};
