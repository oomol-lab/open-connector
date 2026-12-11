import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { meshyActionHandlers, meshyApiBaseUrl, validateMeshyCredential, readMeshyProxyError } from "./runtime.ts";

const service = "meshy";

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, meshyActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: meshyApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
  defaultHeaders: { accept: "application/json" },
  readError: readMeshyProxyError,
});

export const credentialValidators: CredentialValidators = {
  apiKey: validateMeshyCredential,
};
