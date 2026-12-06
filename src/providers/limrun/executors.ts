import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { LimrunActionHandler } from "./runtime.ts";

import { combineProviderActionHandlers, defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { limrunAssetHandlers } from "./runtime-assets.ts";
import { limrunInstanceHandlers } from "./runtime-instances.ts";
import { limrunOrganizationHandlers } from "./runtime-organization.ts";
import { limrunApiBaseUrl, validateLimrunCredential } from "./runtime.ts";

const service = "limrun";

const limrunActionHandlers: ProviderActionHandlers<typeof service, LimrunActionHandler> = combineProviderActionHandlers(
  service,
  limrunInstanceHandlers,
  limrunAssetHandlers,
  limrunOrganizationHandlers,
);

// DNS validation stays on for the whole provider: asset uploads go to a storage host the API
// returns, and the proxy follows whatever redirect the API answers with.
export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, limrunActionHandlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: limrunApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});

export const credentialValidators: CredentialValidators = {
  apiKey: validateLimrunCredential,
};
