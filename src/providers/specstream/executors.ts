import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { specstreamActionHandlers, specstreamApiBaseUrl, validateSpecstreamCredential } from "./runtime.ts";

const service = "specstream";

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, specstreamActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: specstreamApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  apiKey: validateSpecstreamCredential,
};
