import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { OAuthProviderContext } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import { looseArray, optionalRecord, optionalString } from "../../core/cast.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  readProviderJsonBody,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
} from "../provider-runtime.ts";
import { routes } from "./actions.ts";

const baseUrl = "https://api.tiny.com.br/public-api/v3";
const label = "Olist Tiny";

interface RequestOptions {
  method: string;
  resource: string;
  query?: Record<string, unknown>;
  body?: unknown;
}

async function request(
  context: ProviderRequestContext,
  accessToken: string,
  { method, resource, query = {}, body }: RequestOptions,
): Promise<Record<string, unknown>> {
  const url = new URL(baseUrl + resource);
  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(item));
  }
  return runProviderRequest(
    {
      label,
      signal: context.signal,
      timeoutMs: resource.endsWith("/anexos") || optionalRecord(body)?.anexos ? 190_000 : undefined,
    },
    async (signal) => {
      const headers = new Headers({ authorization: "Bearer " + accessToken, accept: "application/json" });
      if (body !== undefined) headers.set("content-type", "application/json");
      const response = await context.fetcher(url, { signal, method, headers, body: JSON.stringify(body) });
      const data = await readProviderJsonBody(response, {
        emptyBody: response.ok && method !== "GET" ? { success: true } : undefined,
        invalidJsonMessage: "Invalid Olist Tiny JSON response",
        invalidJsonStatus: 502,
        invalidJsonFallback: response.ok ? undefined : () => null,
      });
      if (!response.ok) {
        const error = optionalRecord(data);
        const details = looseArray(error?.detalhes).map((item) => {
          const detail = optionalRecord(item);
          return [optionalString(detail?.campo), optionalString(detail?.mensagem)].filter(Boolean).join(": ");
        });
        const message = [optionalString(error?.mensagem), ...details].filter(Boolean).join(". ");
        throw new ProviderRequestError(
          response.status,
          message || "Olist Tiny request failed",
          undefined,
          response.status === 401 || response.status === 403 ? "provider_error" : undefined,
        );
      }
      return Array.isArray(data) ? { items: data } : requiredResponseRecord(data, label);
    },
  );
}

export const credentialValidators: CredentialValidators = {
  async oauth2({ accessToken }, context) {
    const company = await request(context, accessToken, { method: "GET", resource: "/info" });
    return {
      profile: {
        accountId: requiredResponseString(company.cpfCnpj, "Olist Tiny cpfCnpj"),
        displayName: optionalString(company.fantasia) ?? optionalString(company.razaoSocial) ?? label,
      },
    };
  },
};
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "olist_tiny",
  baseUrl,
  auth: { type: "oauth_bearer" },
  defaultHeaders: { accept: "application/json" },
  skipDnsValidation: true,
});
export const executors: ProviderExecutors = defineOAuthProviderExecutors(
  "olist_tiny",
  Object.fromEntries(
    routes.map((route) => [
      route.action.name,
      (input: Record<string, unknown>, context: OAuthProviderContext) => {
        const { body, ...query } = input;
        let resource = route.path;
        for (const key of route.params) {
          resource = resource.replace("{" + key + "}", String(query[key]));
          delete query[key];
        }
        return request(context, context.accessToken, { method: route.method, resource, query, body });
      },
    ]),
  ),
  { skipDnsValidation: true },
);
