import type {
  CredentialValidators,
  ProviderExecutors,
  ProviderProxyExecutor,
  ResolvedCredential,
} from "../../src/core/types.ts";
import type { ShopifyContext } from "../../src/providers/shopify/context.ts";

import { optionalString } from "../../src/core/cast.ts";
import { requireApiKeyCredential } from "../../src/providers/provider-credentials.ts";
import { defineProviderExecutors } from "../../src/providers/provider-executors.ts";
import { defineProviderProxy } from "../../src/providers/provider-proxy.ts";
import { ProviderRequestError } from "../../src/providers/provider-runtime.ts";
import { createShopifyClientCredentialsTokenSource } from "../../src/providers/shopify/client-credentials.ts";
import { buildShopifyApiBaseUrl } from "../../src/providers/shopify/client.ts";
import {
  executors as shopifyExecutors,
  credentialValidators as shopifyValidators,
} from "../../src/providers/shopify/executors.ts";
import { normalizeShopDomain } from "../../src/providers/shopify/shop-domain.ts";
import { orderReads } from "./orders.ts";

const service = "shopify_admin";
const tokenHeader = "x-shopify-access-token";
const getToken = createShopifyClientCredentialsTokenSource();
type ShopKey = Extract<ResolvedCredential, { authType: "api_key" }>;

async function accessToken(key: ShopKey, fetcher: typeof fetch): Promise<string> {
  if (!optionalString(key.values.clientSecret)) return key.apiKey;
  return (await getToken({ ...key.values, clientId: key.apiKey }, fetcher)).accessToken;
}

// Existing connections store the client ID in the API key field. Translate only
// at the boundary so delegated actions retain the host's credential handling.
const delegated: ProviderExecutors = Object.fromEntries(
  Object.entries(shopifyExecutors).map(([id, execute]) => [
    id.replace(/^shopify\./u, "shopify_admin."),
    (input, context) =>
      execute(input, {
        ...context,
        async getCredential(name) {
          if (name !== "shopify") return context.getCredential(name);
          const key = await requireApiKeyCredential(context, service);
          if (!optionalString(key.values.clientSecret)) return key;
          const { values, profile, metadata } = key;
          return { authType: "custom_credential", values: { ...values, clientId: key.apiKey }, profile, metadata };
        },
      }),
  ]),
);

export const executors: ProviderExecutors = {
  ...delegated,
  ...defineProviderExecutors<ShopifyContext>({
    service,
    handlers: orderReads,
    async createContext(context, fetcher) {
      const key = await requireApiKeyCredential(context, service);
      return {
        shopDomain: normalizeShopDomain(key.values.shopDomain),
        accessToken: await accessToken(key, fetcher),
        fetcher,
        signal: context.signal,
      };
    },
  }),
};

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  async baseUrl(context) {
    const { values } = await requireApiKeyCredential(context, service);
    return buildShopifyApiBaseUrl(values.shopDomain);
  },
  auth: { type: "api_key_header", name: tokenHeader },
  async customizeRequest({ credential, headers, url, fetcher }) {
    if (credential?.authType !== "api_key" || normalizeShopDomain(credential.values.shopDomain) !== url.hostname)
      throw new ProviderRequestError(409, "The connected shop changed during this request.");
    headers.set("accept", "application/json");
    headers.set("content-type", "application/json");
    headers.set(tokenHeader, await accessToken(credential, fetcher));
  },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, options) {
    const result = optionalString(input.values.clientSecret)
      ? await shopifyValidators.customCredential!({ values: { ...input.values, clientId: input.apiKey } }, options)
      : await shopifyValidators.apiKey!(input, options);
    if (!result) return;
    return {
      ...result,
      profile: { ...result.profile, accountId: result.profile?.accountId?.replace(/^shopify:/u, "shopify_admin:") },
    };
  },
};
