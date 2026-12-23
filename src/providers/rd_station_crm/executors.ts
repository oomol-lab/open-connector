import type { ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { OAuthProviderContext } from "../provider-executors.ts";

import { optionalString, optionalRecord, looseArray } from "../../core/cast.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  providerUserAgent,
  ProviderRequestError,
  runProviderRequest,
  requiredResponseRecord,
  readProviderErrorBody,
} from "../provider-runtime.ts";
import { endpoints } from "./actions.ts";
const baseUrl = "https://api.rd.services/crm/v2";
const headers = { "accept": "application/json", "user-agent": providerUserAgent };
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "rd_station_crm",
  baseUrl,
  auth: { type: "oauth_bearer" },
  defaultHeaders: headers,
  skipDnsValidation: true,
});
export const executors: ProviderExecutors = defineOAuthProviderExecutors(
  "rd_station_crm",
  Object.fromEntries(
    endpoints.map((entry) => [
      entry.action.name,
      (values: Record<string, unknown>, context: OAuthProviderContext) => {
        const route = entry.route
          .replace("{id}", String(values.id))
          .replace("{pipeline_id}", String(values.pipeline_id))
          .replace("{deal_id}", String(values.deal_id));
        const url = new URL(baseUrl + "/" + route);
        if (values.page != null) url.searchParams.set("page[number]", String(values.page));
        if (values.page_size != null) url.searchParams.set("page[size]", String(values.page_size));
        if (values.filter != null) url.searchParams.set("filter", String(values.filter));
        for (const [key, direction] of Object.entries(optionalRecord(values.sort) ?? {}))
          url.searchParams.set(`sort[${key}]`, String(direction));
        return runProviderRequest({ label: "RD Station CRM", signal: context.signal }, async (signal) => {
          const requestHeaders = new Headers(headers);
          requestHeaders.set("authorization", "Bearer " + context.accessToken);
          if (entry.method !== "GET") requestHeaders.set("content-type", "application/json");
          const response = await context.fetcher(url, {
            method: entry.method,
            headers: requestHeaders,
            body: entry.method === "GET" ? undefined : JSON.stringify({ data: values.data }),
            signal,
          });
          if (!response.ok) {
            const errorBody = optionalRecord(await readProviderErrorBody(response, "RD Station CRM", signal));
            const first = optionalRecord(looseArray(errorBody?.errors)[0]);
            const detail = optionalString(first?.detail);
            throw new ProviderRequestError(
              response.status,
              `RD Station CRM returned HTTP ${response.status}${detail ? ": " + detail : ""}`,
              undefined,
              "provider_error",
            );
          }
          return requiredResponseRecord(await response.json(), "RD Station CRM response");
        });
      },
    ]),
  ),
  { skipDnsValidation: true },
);
