import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { requireCustomCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { validateVobizCredential, vobizActionHandlers, vobizApiBaseUrl } from "./runtime.ts";

const service = "vobiz";

export const executors: ProviderExecutors = defineProviderExecutors({
  service,
  handlers: vobizActionHandlers,
  skipDnsValidation: true,
  async createContext(context, fetcher) {
    const credential = await requireCustomCredential(context, service);
    return {
      authId: credential.values.authId,
      authToken: credential.values.authToken,
      fetcher,
      signal: context.signal,
    };
  },
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: vobizApiBaseUrl,
  // Account details can include auth_secret. Only proxy known operational routes.
  allowedEndpoint: (endpoint) =>
    /^\/Account\/[A-Za-z0-9_-]+\/(?:balance\/[A-Za-z]+|numbers|cdr(?:\/[A-Za-z0-9_-]+)?|Call(?:\/[A-Za-z0-9_-]+)?|Recording)\/?$/.test(
      endpoint.split("?")[0]!,
    ),
  skipDnsValidation: true,
  auth: {
    type: "credential_headers",
    headers: [
      { name: "x-auth-id", source: { type: "credential_value", name: "authId" } },
      { name: "x-auth-token", source: { type: "credential_value", name: "authToken" } },
    ],
  },
});

export const credentialValidators: CredentialValidators = {
  customCredential(input, { fetcher, signal }) {
    return validateVobizCredential(input.values, fetcher, signal);
  },
};
