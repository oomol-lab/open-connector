import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { providerUserAgent } from "../provider-runtime.ts";
import { cloudbrowserActionHandlers, cloudbrowserOrigin, validateCloudbrowserCredential } from "./runtime.ts";

const service = "cloudbrowser";

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, cloudbrowserActionHandlers, {
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateCloudbrowserCredential({ apiKey: input.apiKey }, fetcher, signal);
  },
};

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: cloudbrowserOrigin,
  auth: { type: "bearer" },
  skipDnsValidation: true,
  defaultHeaders: { "accept": "application/json", "user-agent": providerUserAgent },
});
