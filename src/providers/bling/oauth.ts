import type { OAuthClientConfig } from "../../oauth/oauth-client-config-service.ts";
import type { OAuthTokenResult, ProviderOAuthRuntime } from "../../oauth/oauth-token.ts";

import { optionalNumber, optionalRawString, optionalStringArray } from "../../core/cast.ts";
import { requestTokenRevocation } from "../../oauth/oauth-token.ts";
import { basicAuthorizationHeader, ProviderRequestError, requiredResponseRecord } from "../provider-runtime.ts";
import { blingApiBaseUrl, blingHeaders, requestBling } from "./runtime.ts";
export const oauth: ProviderOAuthRuntime = {
  exchangeCode(input) {
    return exchangeToken({ grant_type: "authorization_code", code: input.code }, input.clientConfig, [], input.fetcher);
  },
  refreshAccessToken(input) {
    return exchangeToken(
      { grant_type: "refresh_token", refresh_token: input.refreshToken },
      input.clientConfig,
      optionalStringArray(input.metadata.grantedScopes) ?? [],
      input.fetcher,
    );
  },
  async revokeAccessToken(input) {
    const tokens = [{ token: input.accessToken, token_type_hint: "access_token" }];
    if (input.refreshToken) tokens.push({ token: input.refreshToken, token_type_hint: "refresh_token" });
    for (const body of tokens)
      await requestTokenRevocation({
        revocationUrl: blingApiBaseUrl + "/oauth/revoke",
        fetcher: input.fetcher,
        createError: input.createError,
        request: {
          headers: {
            ...blingHeaders,
            "authorization": basicAuthorizationHeader(
              input.clientConfig.clientId + ":" + input.clientConfig.clientSecret,
            ),
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams(body),
        },
      });
  },
};
async function exchangeToken(
  body: Record<string, string>,
  config: OAuthClientConfig,
  previousScopes: string[],
  fetcher: typeof fetch,
): Promise<OAuthTokenResult> {
  const payload = requiredResponseRecord(
    await requestBling(
      "/oauth/token",
      {
        method: "POST",
        headers: {
          ...blingHeaders,
          "authorization": basicAuthorizationHeader(`${config.clientId}:${config.clientSecret}`),
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(body),
      },
      fetcher,
    ),
    "Bling token response",
  );
  const accessToken = optionalRawString(payload.access_token);
  const refreshToken = optionalRawString(payload.refresh_token) ?? body.refresh_token;
  const expiresIn = optionalNumber(payload.expires_in);
  if (!accessToken || !refreshToken || expiresIn == null || !Number.isFinite(expiresIn) || expiresIn <= 0)
    throw new ProviderRequestError(
      502,
      "Bling token response is missing valid access_token, refresh_token, or expires_in",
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
