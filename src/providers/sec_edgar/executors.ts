import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { SecEdgarContext } from "./runtime.ts";

import { requireCustomCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  secEdgarActionHandlers,
  secEdgarDataUrl,
  secEdgarSiteUrl,
  secEdgarUserAgent,
  validateSecEdgarCredential,
} from "./runtime.ts";

const service = "sec_edgar";

export const executors: ProviderExecutors = defineProviderExecutors<SecEdgarContext>({
  service,
  handlers: secEdgarActionHandlers,
  async createContext(context, fetcher) {
    const credential = await requireCustomCredential(context, service);
    return { userAgent: secEdgarUserAgent(credential.values), fetcher, signal: context.signal };
  },
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: secEdgarDataUrl,
  allowedOrigins: [secEdgarSiteUrl],
  auth: { type: "none" },
  skipDnsValidation: true,
  async customizeRequest({ context, headers }) {
    const credential = await requireCustomCredential(context, service);
    headers.set("user-agent", secEdgarUserAgent(credential.values));
  },
});

export const credentialValidators: CredentialValidators = {
  customCredential(input, { fetcher, signal }) {
    return validateSecEdgarCredential(input.values, { fetcher, signal });
  },
};
