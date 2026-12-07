import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { IntegrationDefinition } from "../../triggers/common/integration.ts";
import type { BitbucketDataCenterContext } from "./client.ts";

import { isPrivateNetworkAccessAllowed } from "../../core/request.ts";
import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { createProviderFetch } from "../provider-runtime.ts";
import { readBitbucketError, resolveBitbucketConnection } from "./client.ts";
import { bitbucketDataCenterActionHandlers, validateBitbucketDataCenterCredential } from "./runtime.ts";
import { bitbucketDataCenterRepoEvent } from "./trigger-on-repo-event.ts";

const service = "bitbucket_data_center";

export const executors: ProviderExecutors = defineProviderExecutors<BitbucketDataCenterContext>({
  service,
  handlers: bitbucketDataCenterActionHandlers,
  async createContext(context, fetcher): Promise<BitbucketDataCenterContext> {
    const credential = await requireApiKeyCredential(context, service);
    return { ...resolveBitbucketConnection(credential), fetcher, signal: context.signal };
  },
  allowPrivateNetwork: isPrivateNetworkAccessAllowed,
});

// The base stops at /rest because Bitbucket serves its API from several roots, such as api and insights.
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  async baseUrl(context) {
    return `${resolveBitbucketConnection(await requireApiKeyCredential(context, service)).baseUrl}/rest`;
  },
  auth: { type: "none" },
  defaultHeaders: { accept: "application/json" },
  async customizeRequest({ context, headers }) {
    const credential = await requireApiKeyCredential(context, service);
    headers.set("authorization", resolveBitbucketConnection(credential).authorization);
  },
  readError: (response) => readBitbucketError(response),
  allowPrivateNetwork: isPrivateNetworkAccessAllowed,
});

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    const guardedFetcher = createProviderFetch({ fetch: fetcher, allowPrivateNetwork: isPrivateNetworkAccessAllowed });
    return validateBitbucketDataCenterCredential(input, guardedFetcher, signal);
  },
};

export const triggers: readonly IntegrationDefinition[] = [bitbucketDataCenterRepoEvent];
