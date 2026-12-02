import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { IntegrationDefinition } from "../../triggers/common/integration.ts";
import type { TikTokShopClient } from "./runtime.ts";

import { optionalString } from "../../core/cast.ts";
import { requireOAuthCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { requiredInputString } from "../provider-runtime.ts";
import { actionHandlers } from "./handlers.ts";
import { apiBaseUrl, signRequest } from "./runtime.ts";
import { tiktokShopEvent } from "./trigger-on-shop-event.ts";
export { oauth } from "./oauth.ts";
function signingConfig(secret: Record<string, unknown> | undefined): TikTokShopClient {
  return {
    clientId: requiredInputString(secret?.clientId, "TikTok Shop app key"),
    clientSecret: requiredInputString(secret?.clientSecret, "TikTok Shop app secret"),
  };
}
export const executors: ProviderExecutors = defineProviderExecutors({
  service: "tiktok_shop",
  skipDnsValidation: true,
  async createContext(context, fetcher) {
    const credential = await requireOAuthCredential(context, "tiktok_shop");
    return { accessToken: credential.accessToken, clientConfig: signingConfig(credential.providerSecret), fetcher };
  },
  handlers: actionHandlers,
});
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "tiktok_shop",
  baseUrl: apiBaseUrl,
  auth: { type: "none" },
  skipDnsValidation: true,
  redirect: "manual",
  sensitiveHeaders: ["x-tts-access-token"],
  async customizeRequest({ context, url, headers, body, setBody }) {
    if (!headers.has("accept")) headers.set("accept", "application/json");
    const credential = await requireOAuthCredential(context, "tiktok_shop");
    const config = signingConfig(credential.providerSecret);
    headers.delete("authorization");
    headers.set("x-tts-access-token", credential.accessToken);
    url.searchParams.delete("access_token");
    url.searchParams.delete("app_secret");
    url.searchParams.set("app_key", config.clientId);
    url.searchParams.set("timestamp", String(Math.floor(Date.now() / 1000)));
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    const multipart = headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "multipart/form-data";
    let text = "";
    if (!multipart && body != null) {
      text = typeof body === "string" ? body : JSON.stringify(body);
      setBody(text);
    }
    url.searchParams.set("sign", signRequest(url, text, config.clientSecret));
  },
});
export const credentialValidators: CredentialValidators = {
  async oauth2(input) {
    const id = requiredInputString(input.metadata.openId, "TikTok Shop open_id");
    return {
      profile: { accountId: id, displayName: optionalString(input.metadata.sellerName) || "TikTok Shop Seller" },
      grantedScopes: optionalString(input.metadata.scope)?.split(" ").filter(Boolean),
      metadata: { openId: id, sellerBaseRegion: input.metadata.sellerBaseRegion, userType: input.metadata.userType },
    };
  },
};
export const triggers: IntegrationDefinition[] = [tiktokShopEvent];
