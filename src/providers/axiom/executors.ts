import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { AxiomContext } from "./runtime.ts";

import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineProviderExecutors, mapProviderActionHandlers } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { axiomOperations } from "./actions.ts";
import {
  axiomApiUrl,
  axiomEdgeUrls,
  createAxiomContext,
  isApiToken,
  readAxiomError,
  runAxiomOperation,
  validateAxiomCredential,
} from "./runtime.ts";

const service = "axiom";

export const executors: ProviderExecutors = defineProviderExecutors<AxiomContext>({
  service,
  handlers: mapProviderActionHandlers(
    service,
    axiomOperations,
    (operation) => (input: Record<string, unknown>, context: AxiomContext) =>
      runAxiomOperation(operation, input, context),
  ),
  async createContext(context, fetcher) {
    const { values } = await requireApiKeyCredential(context, service);
    return createAxiomContext(values, { fetcher, signal: context.signal });
  },
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: axiomApiUrl,
  allowedOrigins: axiomEdgeUrls,
  auth: {
    type: "credential_headers",
    headers: [
      { name: "authorization", source: { type: "api_key" }, prefix: "Bearer " },
      { name: "x-axiom-org-id", source: { type: "credential_value", name: "orgId" }, optional: true },
    ],
  },
  defaultHeaders: { accept: "application/json" },
  customizeRequest({ credential, headers }) {
    if (credential?.authType === "api_key" && isApiToken(credential.apiKey)) headers.delete("x-axiom-org-id");
  },
  readError: readAxiomError,
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  apiKey({ values }, { fetcher, signal }) {
    return validateAxiomCredential(createAxiomContext(values, { fetcher, signal }));
  },
};
