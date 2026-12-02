import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderOAuthRuntime } from "../../oauth/oauth-token.ts";

import {
  compactObject,
  optionalBoolean,
  optionalRawString,
  optionalScalarString,
  optionalStringArray,
} from "../../core/cast.ts";
import { requireOAuthCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { ProviderRequestError, requiredResponseRecord } from "../provider-runtime.ts";
import { lazadaCountryOrigins } from "./countries.ts";
import {
  applyLazadaProxyAuth,
  lazadaHandlers,
  readSigningClient,
  requestLazadaApi,
  requestLazadaToken,
  resolveLazadaApiBaseUrl,
  resolveLazadaCountry,
} from "./runtime.ts";
export const executors: ProviderExecutors = defineProviderExecutors({
  service: "lazada",
  skipDnsValidation: true,
  async createContext(context, fetcher) {
    const credential = await requireOAuthCredential(context, "lazada");
    return {
      accessToken: credential.accessToken,
      clientConfig: readSigningClient(credential.providerSecret),
      providerMetadata: credential.metadata,
      fetcher,
    };
  },
  handlers: lazadaHandlers,
});
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "lazada",
  async baseUrl(context) {
    return resolveLazadaApiBaseUrl((await requireOAuthCredential(context, "lazada")).metadata.country);
  },
  allowedOrigins: Object.values(lazadaCountryOrigins),
  auth: { type: "none" },
  defaultHeaders: { accept: "application/json" },
  skipDnsValidation: true,
  redirect: "manual",
  customizeRequest: applyLazadaProxyAuth,
});
export const credentialValidators: CredentialValidators = {
  async oauth2(input, { fetcher }) {
    const accessToken = input.accessToken;
    const clientConfig = readSigningClient(input.providerSecret);
    const providerMetadata = input.metadata;
    const country = resolveLazadaCountry(
      providerMetadata?.country,
      resolveLazadaCountry(clientConfig.extra?.country, "SG"),
    );
    const response = await requestLazadaApi({
      accessToken,
      clientConfig,
      country,
      method: "GET",
      apiPath: "/seller/get",
      fetcher,
    });
    const seller = requiredResponseRecord(response.data, "Lazada seller");
    const sellerId =
      optionalScalarString(seller.seller_id) ??
      optionalScalarString(providerMetadata?.accountId) ??
      optionalRawString(seller.short_code)?.trim() ??
      optionalRawString(providerMetadata?.account)?.trim();
    if (!sellerId) {
      throw new ProviderRequestError(
        502,
        "Lazada seller response is missing seller identity",
        undefined,
        "provider_error",
      );
    }
    const accountLabel =
      optionalRawString(seller.name)?.trim() ||
      optionalRawString(seller.short_code)?.trim() ||
      optionalRawString(providerMetadata?.account)?.trim() ||
      `Lazada Seller (${country})`;
    return {
      profile: {
        accountId: `${country}:${sellerId}`,
        displayName: accountLabel,
      },
      metadata: compactObject({
        ...providerMetadata,
        country,
        sellerId,
        shortCode: optionalRawString(seller.short_code)?.trim() || undefined,
        cb: optionalBoolean(seller.cb),
        location: optionalRawString(seller.location)?.trim() || undefined,
      }),
    };
  },
};
export const oauth: ProviderOAuthRuntime = {
  buildAuthorizationUrl({ authorizationUrl, clientConfig }) {
    resolveLazadaCountry(clientConfig.extra.country, "SG");
    return authorizationUrl.toString();
  },
  exchangeCode(input) {
    return requestLazadaToken("/auth/token/create", input.clientConfig, { code: input.code }, input.fetcher);
  },
  refreshAccessToken(input) {
    return requestLazadaToken(
      "/auth/token/refresh",
      input.clientConfig,
      { refresh_token: input.refreshToken },
      input.fetcher,
      {
        fallbackRefreshToken: input.refreshToken,
        previousProviderScopes: optionalStringArray(input.metadata.grantedScopes),
      },
    );
  },
};
