import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { sofyaActionHandlers, sofyaApiBaseUrl, sofyaRequestTimeoutMs, validateSofyaCredential } from "./runtime.ts";

const service = "sofya";

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, sofyaActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: sofyaApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  timeoutMs: sofyaRequestTimeoutMs,
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  apiKey: validateSofyaCredential,
};
