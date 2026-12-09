import type { CredentialValidators, ProviderProxyExecutor } from "../../core/types.ts";

import { defineProviderProxy } from "../provider-proxy.ts";
import { executors, validateYirCredential, yirApiBaseUrl } from "./runtime.ts";

export { executors };

const service = "yir";

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateYirCredential(input.apiKey, fetcher, signal);
  },
};

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: yirApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});
