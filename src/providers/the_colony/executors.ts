import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  exchangeTheColonyToken,
  theColonyActionHandlers,
  theColonyApiBaseUrl,
  validateTheColonyCredential,
} from "./runtime.ts";

const service = "the_colony";

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, theColonyActionHandlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: theColonyApiBaseUrl,
  auth: {
    type: "bearer_resolver",
    async resolve({ context, fetcher, signal }) {
      const { apiKey } = await requireApiKeyCredential(context, service);
      return { accessToken: await exchangeTheColonyToken({ apiKey, fetcher, signal }, "execute") };
    },
  },
  defaultHeaders: { accept: "application/json" },
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateTheColonyCredential(input.apiKey, fetcher, signal);
  },
};
