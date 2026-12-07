import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  geminiOmniFlashActionHandlers,
  geminiOmniFlashApiBaseUrl,
  validateGeminiOmniFlashCredential,
} from "./runtime.ts";

const service = "gemini_omni_flash";

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, geminiOmniFlashActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: geminiOmniFlashApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Key " },
  skipDnsValidation: true,
  defaultHeaders: { accept: "application/json" },
});

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateGeminiOmniFlashCredential(input.apiKey, fetcher, signal);
  },
};
