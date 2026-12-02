import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { compactObject, optionalNumber, optionalRecord, optionalString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { readProviderErrorTextBody, requiredResponseRecord } from "../provider-runtime.ts";
import { apolloApiBaseUrl, createApolloError, requestApolloJson } from "./request.ts";
import { apolloActionHandlers } from "./runtime.ts";
const service = "apollo";
export const executors: ProviderExecutors = defineApiKeyProviderExecutors(
  service,
  Object.fromEntries(
    Object.entries(apolloActionHandlers).map(([name, handler]) => [
      name,
      (input, context) =>
        handler({ apiKey: context.apiKey, actionName: name, input, signal: context.signal }, context.fetcher),
    ]),
  ),
);
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apolloApiBaseUrl,
  auth: { type: "api_key_header", name: "x-api-key" },
  skipDnsValidation: true,
  async readError(response) {
    const text = await readProviderErrorTextBody(response, "Apollo proxy error");
    let payload: unknown = text;
    try {
      payload = JSON.parse(text);
    } catch {}
    return createApolloError(response.status, payload);
  },
  customizeRequest({ headers }) {
    headers.set("accept", "application/json");
  },
});
export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const payload = await requestApolloJson({
      apiKey: input.apiKey,
      path: "/api/v1/usage_stats/api_usage_stats",
      method: "POST",
      fetcher,
      signal,
    });
    const usage = normalizeUsageStats(payload);
    return {
      profile: {
        accountId: usage.teamId,
        displayName: "Apollo Master API Key",
      },
      metadata: compactObject({
        apiBaseUrl: apolloApiBaseUrl,
        validationEndpoint: "/api/v1/usage_stats/api_usage_stats",
        teamId: usage.teamId,
        creditsUsed: usage.credits.used,
        creditsLimit: usage.credits.limit,
        creditsRemaining: usage.credits.remaining,
        usagePeriodStart: usage.usagePeriodStart,
        usagePeriodEnd: usage.usagePeriodEnd,
      }),
    };
  },
};
function normalizeUsageStats(payload: unknown): {
  teamId?: string;
  credits: {
    used?: number;
    limit?: number;
    remaining?: number;
  };
  endpoints: unknown[];
  usagePeriodStart?: string;
  usagePeriodEnd?: string;
  raw: Record<string, unknown>;
} {
  const record = requiredResponseRecord(payload, "Apollo usage stats response");
  const creditsRecord = optionalRecord(record.credits) ?? {};
  return {
    teamId: optionalString(record.team_id),
    credits: {
      used: optionalNumber(creditsRecord.used),
      limit: optionalNumber(creditsRecord.limit),
      remaining: optionalNumber(creditsRecord.remaining),
    },
    endpoints: Array.isArray(record.endpoints) ? record.endpoints : [],
    usagePeriodStart: optionalString(record.usage_period_start),
    usagePeriodEnd: optionalString(record.usage_period_end),
    raw: record,
  };
}
