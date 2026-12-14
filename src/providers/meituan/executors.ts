import type {
  CredentialValidationResult,
  CredentialValidators,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../../core/types.ts";
import type { ProviderActionHandlers, ApiKeyProviderContext, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalString, requiredString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { providerInputError } from "../provider-runtime.ts";
import {
  callMeituanTool,
  hashMeituanToken,
  meituanApiOrigin,
  meituanDefaultCity,
  meituanTravelTimeoutMs,
} from "./runtime.ts";

const service = "meituan";
const meituanTravelPath = "/v1/api/voyage/openapi/query";

interface MeituanTravelRequest {
  query: string;
  city: string;
  originQuery: string;
}

const meituanActionHandlers: ProviderActionHandlers<"meituan", ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  query_travel(input, context) {
    const query = requiredString(input.query, "query", providerInputError);
    const city = optionalString(input.city) ?? meituanDefaultCity;
    const originQuery = optionalString(input.originQuery) ?? query;
    return requestMeituanTravel(
      {
        query,
        city,
        originQuery,
      },
      context,
    );
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, meituanActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: `${meituanApiOrigin}${meituanTravelPath}`,
  auth: { type: "api_key_header", name: "Authorization" },
  skipDnsValidation: true,
  customizeRequest({ headers }) {
    headers.set("accept", "application/json");
  },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input): Promise<CredentialValidationResult> {
    const apiKey = requiredString(input.apiKey, "apiKey", providerInputError);
    const tokenHash = hashMeituanToken(apiKey);
    return {
      profile: {
        accountId: `meituan:personal:${tokenHash}`,
        displayName: `Meituan Personal Developer · ${tokenHash.slice(-6)}`,
      },
    };
  },
};

async function requestMeituanTravel(
  request: MeituanTravelRequest,
  context: ApiKeyProviderContext,
): Promise<{ content: string }> {
  return callMeituanTool({
    apiKey: context.apiKey,
    fetcher: context.fetcher,
    signal: context.signal,
    path: meituanTravelPath,
    label: "Meituan Travel",
    timeoutMs: meituanTravelTimeoutMs,
    body: {
      city: request.city,
      query: request.query,
      originQuery: request.originQuery,
    },
  });
}
