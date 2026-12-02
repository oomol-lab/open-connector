import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderOAuthRuntime } from "../../oauth/oauth-token.ts";

import { requestAuthorizationCodeToken } from "../../oauth/oauth-token.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { dida365ActionHandlers, dida365ApiBaseUrl, fetchDida365CurrentAccount } from "./runtime.ts";

const service = "dida365";

export const executors: ProviderExecutors = defineOAuthProviderExecutors(service, dida365ActionHandlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: dida365ApiBaseUrl,
  auth: { type: "oauth_bearer" },
  skipDnsValidation: true,
  customizeRequest({ headers }) {
    headers.set("accept", "application/json");
  },
});

export const credentialValidators: CredentialValidators = {
  async oauth2(input, { fetcher, signal }) {
    return fetchDida365CurrentAccount(input.accessToken, fetcher, signal);
  },
};

export const oauth: ProviderOAuthRuntime = {
  async exchangeCode(input) {
    return requestAuthorizationCodeToken({
      code: input.code,
      clientId: input.clientConfig.clientId,
      clientSecret: input.clientConfig.clientSecret,
      redirectUri: input.redirectUri,
      tokenEndpointAuthMethod: "client_secret_basic",
      tokenUrl: input.tokenUrl,
      extraFields: { scope: (input.clientConfig.requestedScopes ?? ["tasks:read", "tasks:write"]).join(" ") },
      signal: input.signal,
      createError: input.createError,
    });
  },
};
