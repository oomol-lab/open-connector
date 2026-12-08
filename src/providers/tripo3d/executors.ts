import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { tripo3dActionHandlers, tripo3dApiBaseUrl, validateTripo3dCredential } from "./runtime.ts";

const service = "tripo3d";

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, tripo3dActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: tripo3dApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
  defaultHeaders: { accept: "application/json" },
});

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateTripo3dCredential(input.apiKey, fetcher, signal);
  },
};
