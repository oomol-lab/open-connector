import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { OAuthTokenResult, ProviderOAuthRuntime } from "../../oauth/oauth-token.ts";

import { optionalNumber, optionalRawString, optionalStringArray } from "../../core/cast.ts";
import { requestTokenRevocation } from "../../oauth/oauth-token.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { ProviderRequestError, basicAuthorizationHeader, requiredResponseRecord } from "../provider-runtime.ts";
import { contaAzulActionHandlers } from "./handlers.ts";
import { contaAzulApiBaseUrl, encodeContaAzulId, requestBusinessApi, requestContaAzul } from "./runtime.ts";
import { normalizeContaAzulDates } from "./validation.ts";
export const executors: ProviderExecutors = defineOAuthProviderExecutors(
  "conta_azul",
  Object.fromEntries(
    Object.entries(contaAzulActionHandlers).map(([name, handler]) => [
      name,
      (input, context) => handler(normalizeContaAzulDates(name, input), context),
    ]),
  ),
);
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "conta_azul",
  baseUrl: contaAzulApiBaseUrl,
  auth: { type: "oauth_bearer" },
  defaultHeaders: { accept: "application/json" },
  skipDnsValidation: true,
});
export const credentialValidators: CredentialValidators = {
  async oauth2(input, { fetcher }) {
    const company = requiredResponseRecord(
      await requestBusinessApi(input.accessToken, "GET", "/v1/pessoas/conta-conectada", fetcher),
      "Conta Azul company",
    );
    const id = optionalRawString(company.id_empresa);
    if (!id)
      throw new ProviderRequestError(
        502,
        "Conta Azul company response is missing id_empresa",
        undefined,
        "provider_error",
      );
    return {
      profile: {
        accountId: id,
        displayName:
          optionalRawString(company.nome_fantasia) ?? optionalRawString(company.razao_social) ?? "Conta Azul Company",
      },
      metadata: { companyId: id },
    };
  },
};
export const oauth: ProviderOAuthRuntime = {
  buildAuthorizationUrl({ authorizationUrl }) {
    return "https://login.contaazul.com/#/oauth/authorize?" + authorizationUrl.searchParams;
  },
  exchangeCode(input) {
    return exchangeToken(
      { grant_type: "authorization_code", code: input.code, redirect_uri: input.redirectUri },
      input.clientConfig.clientId,
      input.clientConfig.clientSecret,
      [],
      input.fetcher,
    );
  },
  refreshAccessToken(input) {
    return exchangeToken(
      { grant_type: "refresh_token", refresh_token: input.refreshToken },
      input.clientConfig.clientId,
      input.clientConfig.clientSecret,
      optionalStringArray(input.metadata.grantedScopes) ?? [],
      input.fetcher,
    );
  },
  async revokeAccessToken(input) {
    let id = optionalRawString(input.providerMetadata?.companyId);
    if (!id) {
      const company = requiredResponseRecord(
        await requestBusinessApi(input.accessToken, "GET", "/v1/pessoas/conta-conectada", input.fetcher),
        "Conta Azul company",
      );
      id = optionalRawString(company.id_empresa);
    }
    if (!id)
      throw new ProviderRequestError(
        502,
        "Conta Azul company response is missing id_empresa",
        undefined,
        "provider_error",
      );
    await requestTokenRevocation({
      revocationUrl: contaAzulApiBaseUrl + "/oauth/connections/" + encodeContaAzulId(id, "companyId"),
      request: { method: "DELETE", headers: { authorization: "Bearer " + input.accessToken } },
      fetcher: input.fetcher,
      createError: input.createError,
      isRevoked: (response) => response.status === 204 || response.status === 404,
    });
  },
};
async function exchangeToken(
  body: Record<string, string>,
  clientId: string,
  clientSecret: string,
  previousScopes: string[],
  fetcher: typeof fetch,
): Promise<OAuthTokenResult> {
  const payload = requiredResponseRecord(
    await requestContaAzul(
      "/oauth/token",
      {
        method: "POST",
        headers: {
          "authorization": basicAuthorizationHeader(`${clientId}:${clientSecret}`),
          "content-type": "application/x-www-form-urlencoded",
          "accept": "application/json",
        },
        body: new URLSearchParams(body),
      },
      fetcher,
      body.grant_type === "refresh_token",
    ),
    "Conta Azul token",
  );
  const accessToken = optionalRawString(payload.access_token);
  const expiresIn = optionalNumber(payload.expires_in);
  if (!accessToken || expiresIn == null || expiresIn <= 0)
    throw new ProviderRequestError(
      502,
      "Conta Azul token response is missing access_token or expires_in",
      undefined,
      "provider_error",
    );
  const refreshToken = optionalRawString(payload.refresh_token);
  if (!refreshToken)
    throw new ProviderRequestError(
      502,
      "Conta Azul token response is missing refresh_token",
      undefined,
      "provider_error",
    );
  const scope = optionalRawString(payload.scope);
  return {
    accessToken,
    refreshToken,
    tokenType: optionalRawString(payload.token_type) ?? "Bearer",
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    metadata: { grantedScopes: scope === undefined ? previousScopes : scope.split(" ").filter(Boolean) },
  };
}
