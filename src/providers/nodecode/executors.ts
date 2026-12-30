import type { CredentialValidators, ProviderProxyExecutor } from "../../core/types.ts";

import { defineProviderProxy } from "../provider-proxy.ts";
import { executors, nodecodeApiBaseUrl, nodecodeInferenceTimeoutMs, validateNodecodeCredential } from "./runtime.ts";

export { executors };

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateNodecodeCredential(input.apiKey, fetcher, signal);
  },
};

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "nodecode",
  baseUrl: nodecodeApiBaseUrl,
  timeoutMs: nodecodeInferenceTimeoutMs,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});
