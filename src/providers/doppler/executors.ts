import type {
  CredentialValidators,
  ExecutionContext,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../../core/types.ts";
import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";
import type { DopplerActionContext } from "./runtime.shared.ts";

import { requireApiKeyCredential } from "../provider-credentials.ts";
import { combineProviderActionHandlers, defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { dopplerChangeRequestActionHandlers } from "./runtime.change-requests.ts";
import { dopplerIntegrationActionHandlers } from "./runtime.integrations.ts";
import { dopplerLogActionHandlers } from "./runtime.logs.ts";
import { dopplerProjectActionHandlers, validateDopplerCredential } from "./runtime.projects.ts";
import { dopplerSecretActionHandlers } from "./runtime.secrets.ts";
import { dopplerApiBaseUrl } from "./runtime.shared.ts";
import { dopplerTokenActionHandlers } from "./runtime.tokens.ts";

const service = "doppler";

const dopplerActionHandlers: ProviderActionHandlers<
  "doppler",
  ProviderRuntimeHandler<DopplerActionContext>
> = combineProviderActionHandlers<"doppler", ProviderRuntimeHandler<DopplerActionContext>>(
  service,
  dopplerProjectActionHandlers,
  dopplerSecretActionHandlers,
  dopplerLogActionHandlers,
  dopplerTokenActionHandlers,
  dopplerIntegrationActionHandlers,
  dopplerChangeRequestActionHandlers,
);

export const executors: ProviderExecutors = defineProviderExecutors<DopplerActionContext>({
  service,
  handlers: dopplerActionHandlers,
  async createContext(context: ExecutionContext, fetcher: ProviderFetch): Promise<DopplerActionContext> {
    const credential = await requireApiKeyCredential(context, service);
    return {
      accessToken: credential.apiKey,
      fetcher,
      signal: context.signal,
    };
  },
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: dopplerApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    return validateDopplerCredential({ accessToken: input.apiKey, fetcher, signal });
  },
};
