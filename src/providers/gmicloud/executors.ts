import type { CredentialValidators, ProviderProxyExecutor } from "../../core/types.ts";

import { defineProviderProxy } from "../provider-proxy.ts";
import { executors, gmicloudApiBaseUrl, gmicloudInferenceTimeoutMs, validateGmicloudCredential } from "./runtime.ts";

export { executors };

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateGmicloudCredential(input.apiKey, fetcher, signal);
  },
};

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "gmicloud",
  baseUrl: gmicloudApiBaseUrl,
  timeoutMs: gmicloudInferenceTimeoutMs,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});
