import type {
  CredentialValidationResult,
  CredentialValidators,
  ExecutionContext,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../../core/types.ts";
import type { PollDefinition } from "../../triggers/common/poll.ts";
import type { ArgocdContext } from "./runtime.ts";

import { optionalString } from "../../core/cast.ts";
import { createCustomCaFetch, normalizeCertificateAuthority } from "../../core/custom-ca-fetch.ts";
import { isPrivateNetworkAccessAllowed } from "../../core/request.ts";
import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy, providerProxyEndpointPrefixes } from "../provider-proxy.ts";
import {
  argocdActionHandlers,
  createArgocdContext,
  normalizeArgocdBaseUrl,
  readArgocdError,
  validateArgocdCredential,
} from "./runtime.ts";
import { argocdApplicationEvent } from "./trigger-on-application-event.ts";

const service = "argocd";

export const executors: ProviderExecutors = defineProviderExecutors<ArgocdContext>({
  service,
  handlers: argocdActionHandlers,
  async createContext(context: ExecutionContext, fetcher: typeof fetch): Promise<ArgocdContext> {
    const credential = await requireApiKeyCredential(context, service);
    return createArgocdContext(credential.values, credential.apiKey, fetcher, context.signal);
  },
  allowPrivateNetwork: isPrivateNetworkAccessAllowed,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: async (context) => {
    const credential = await requireApiKeyCredential(context, service);
    return normalizeArgocdBaseUrl(optionalString(credential.metadata.baseUrl) ?? credential.values.baseUrl);
  },
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  allowedEndpoint: providerProxyEndpointPrefixes("/api/v1", "/api/version"),
  // Argo CD answers 415 to anything but a GET without this type, including a DELETE that has no body.
  defaultHeaders: { "content-type": "application/json" },
  readError: (response) => readArgocdError(response),
  allowPrivateNetwork: isPrivateNetworkAccessAllowed,
  async transport(context) {
    const credential = await requireApiKeyCredential(context, service);
    const certificateAuthority = normalizeCertificateAuthority(credential.values.caCertificate, "caCertificate");
    return certificateAuthority ? createCustomCaFetch(certificateAuthority) : undefined;
  },
});

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }): Promise<CredentialValidationResult> {
    return validateArgocdCredential(input.values, input.apiKey, fetcher, signal);
  },
};

export const triggers: readonly PollDefinition[] = [argocdApplicationEvent];
