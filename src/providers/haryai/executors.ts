import type { CredentialValidators, ProviderProxyExecutor } from "../../core/types.ts";

import { defineProviderProxy } from "../provider-proxy.ts";
import { executors, haryaiApiBaseUrl, validateHaryaiCredential } from "./runtime.ts";

export { executors };

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateHaryaiCredential(input.apiKey, fetcher, signal);
  },
};

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "haryai",
  baseUrl: haryaiApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});
