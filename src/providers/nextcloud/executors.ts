import type { CredentialValidators, ExecutionContext, ProviderExecutors } from "../../core/types.ts";

import { isPrivateNetworkAccessAllowed } from "../../core/request.ts";
import { requireCustomCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { createProviderFetch } from "../provider-runtime.ts";
import { createNextcloudContext, nextcloudActionHandlers, validateNextcloudCredential } from "./runtime.ts";

const service = "nextcloud";

export const executors: ProviderExecutors = defineProviderExecutors({
  service,
  handlers: nextcloudActionHandlers,
  allowPrivateNetwork: isPrivateNetworkAccessAllowed,
  async createContext(context: ExecutionContext, fetcher: typeof fetch) {
    const credential = await requireCustomCredential(context, service);
    return createNextcloudContext(credential.values, fetcher, context.signal, context.transitFiles);
  },
  fallbackMessage: "Nextcloud request failed",
});

export const credentialValidators: CredentialValidators = {
  customCredential(input, { fetcher, signal }) {
    const guardedFetcher = createProviderFetch({ fetch: fetcher, allowPrivateNetwork: isPrivateNetworkAccessAllowed });
    return validateNextcloudCredential(input.values, guardedFetcher, signal);
  },
};
