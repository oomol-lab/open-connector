import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { ProviderRequestError, providerUserAgent } from "../provider-runtime.ts";
import { persistiqRoutes } from "./routes.ts";
import { requestPersistiq } from "./runtime.ts";
async function execute(actionName: string, data: Record<string, unknown>, apiKey: string, fetcher: typeof fetch) {
  const route = persistiqRoutes[actionName]!;
  const { id, ...fields } = data;
  if (id === "." || id === "..") {
    throw new ProviderRequestError(400, "PersistIQ lead ID cannot be a dot segment", undefined, "invalid_input");
  }
  const path = route.path.replace("{id}", encodeURIComponent(String(id)));
  return requestPersistiq(route.method, path, fields, apiKey, fetcher);
}
export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher }) {
    await requestPersistiq("GET", "lead_fields", {}, input.apiKey, fetcher);
    return {
      profile: { displayName: "PersistIQ API Key" },
      grantedScopes: [],
      metadata: { validationEndpoint: "/v1/lead_fields" },
    };
  },
};
export const executors: ProviderExecutors = defineApiKeyProviderExecutors(
  "persistiq",
  Object.fromEntries(
    Object.keys(persistiqRoutes).map((name) => [
      name,
      (input, { apiKey, fetcher }) => execute(name, input, apiKey, fetcher),
    ]),
  ),
  { skipDnsValidation: true },
);
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "persistiq",
  baseUrl: "https://api.persistiq.com/v1/",
  defaultHeaders: { "accept": "application/json", "user-agent": providerUserAgent },
  auth: { type: "api_key_header", name: "x-api-key" },
  skipDnsValidation: true,
});
