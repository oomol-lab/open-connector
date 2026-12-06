import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { defineBearerProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { limrunMcpEndpoint } from "./endpoints.ts";
import { limrunMcpActionHandlers, validateLimrunMcpCredential } from "./runtime.ts";

const service = "limrun_mcp";

export const executors: ProviderExecutors = defineBearerProviderExecutors(service, limrunMcpActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: limrunMcpEndpoint,
  auth: { type: "bearer" },
  skipDnsValidation: true,
  customizeRequest({ headers }) {
    headers.set("accept", "application/json, text/event-stream");
  },
});

export const credentialValidators: CredentialValidators = {
  apiKey(input, options) {
    return validateLimrunMcpCredential(input.apiKey, undefined, options);
  },
  oauth2(credential, options) {
    return validateLimrunMcpCredential(credential.accessToken, credential.metadata.scope, options);
  },
};
