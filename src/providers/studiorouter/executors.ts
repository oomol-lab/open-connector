import type { CredentialValidators, ProviderProxyExecutor } from "../../core/types.ts";

import { defineProviderProxy } from "../provider-proxy.ts";
import { executors, studiorouterApiBaseUrl, validateStudiorouterCredential } from "./runtime.ts";

export { executors };

const service = "studiorouter";

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateStudiorouterCredential(input.apiKey, fetcher, signal);
  },
};

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: studiorouterApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});
