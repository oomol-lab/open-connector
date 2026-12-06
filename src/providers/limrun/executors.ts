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

// DNS validation stays on: asset uploads go to a storage host the API returns, not a literal.
export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, limrunActionHandlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: limrunApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  apiKey: validateLimrunCredential,
};
