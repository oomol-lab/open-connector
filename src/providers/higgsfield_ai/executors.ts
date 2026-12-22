import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { HiggsfieldAiContext } from "./runtime.ts";

import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { requiredInputString } from "../provider-runtime.ts";
import { higgsfieldAiActionHandlers, higgsfieldAiApiBaseUrl, validateHiggsfieldAiCredential } from "./runtime.ts";

const service = "higgsfield_ai";

export const executors: ProviderExecutors = defineProviderExecutors<HiggsfieldAiContext>({
  service,
  handlers: higgsfieldAiActionHandlers,
  skipDnsValidation: true,
  async createContext(context, fetcher): Promise<HiggsfieldAiContext> {
    const credential = await requireApiKeyCredential(context, service);
    return {
      apiKey: credential.apiKey,
      apiSecret: requiredInputString(credential.values.apiSecret, "apiSecret"),
      fetcher,
      signal: context.signal,
    };
  },
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: higgsfieldAiApiBaseUrl,
  auth: {
    type: "bearer_resolver",
    async resolve({ context }) {
      const credential = await requireApiKeyCredential(context, service);
      return {
        tokenType: "Key",
        accessToken: `${credential.apiKey}:${requiredInputString(credential.values.apiSecret, "apiSecret")}`,
      };
    },
  },
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateHiggsfieldAiCredential(
      input.apiKey,
      requiredInputString(input.values.apiSecret, "apiSecret"),
      fetcher,
      signal,
    );
  },
};
