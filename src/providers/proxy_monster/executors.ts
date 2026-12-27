import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { compactObject, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  readProviderErrorBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "proxy_monster";
const providerName = "proxy.monster";
const apiBaseUrl = "https://dashboard.proxy.monster/api/v1";

type ProxyMonsterHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

export const proxyMonsterActionHandlers: ProviderActionHandlers<typeof service, ProxyMonsterHandler> = {
  get_account(_input, context) {
    return requestProxyMonster(context, { path: "/account" });
  },
  list_products(_input, context) {
    return requestProxyMonster(context, { path: "/products" });
  },
  get_quote(input, context) {
    return requestProxyMonster(context, { path: "/quotes", body: compactObject(input) });
  },
  list_services(input, context) {
    return requestProxyMonster(context, {
      path: "/services",
      query: {
        product: optionalString(input.product),
        status: optionalString(input.status),
        limit: optionalInteger(input.limit),
        cursor: optionalString(input.cursor),
      },
    });
  },
  get_service(input, context) {
    return requestProxyMonster(context, { path: servicePath(input) });
  },
  get_proxy_list(input, context) {
    return requestProxyMonster(context, {
      path: `${servicePath(input)}/proxy-list`,
      query: {
        format: optionalString(input.format),
        protocol: optionalString(input.protocol),
        quantity: optionalInteger(input.quantity),
        country: optionalString(input.country),
        session: optionalString(input.session),
        session_minutes: optionalInteger(input.session_minutes),
      },
    });
  },
  get_usage(input, context) {
    return requestProxyMonster(context, {
      path: "/usage",
      query: {
        from: optionalString(input.from),
        to: optionalString(input.to),
        service_id: optionalString(input.service_id),
      },
    });
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, proxyMonsterActionHandlers);

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const account = await requestProxyMonster(
      { apiKey: input.apiKey, fetcher, signal },
      { path: "/account", phase: "validate" },
    );
    const email = optionalString(account.email);
    return {
      profile: {
        accountId: optionalString(account.id) ?? email ?? "api_key",
        displayName: email ?? "proxy.monster API Token",
      },
      metadata: { apiBaseUrl },
    };
  },
};

function servicePath(input: Record<string, unknown>): string {
  return `/services/${encodePathSegment(requiredInputString(input.service_id, "service_id"))}`;
}

interface ProxyMonsterRequest {
  path: string;
  query?: Record<string, QueryValue>;
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

async function requestProxyMonster(
  context: ApiKeyProviderContext,
  request: ProxyMonsterRequest,
): Promise<Record<string, unknown>> {
  const payload = await runProviderRequest({ label: providerName, signal: context.signal }, (signal) =>
    requestJson({
      providerName,
      baseUrl: apiBaseUrl,
      path: request.path,
      query: request.query,
      headers: { authorization: `Bearer ${context.apiKey}` },
      body: request.body,
      phase: request.phase,
      fetcher: context.fetcher,
      signal,
      readError: readProxyMonsterError,
    }),
  );
  return objectPayload(payload, providerName);
}

/** Errors use one envelope: error.code, error.message, optional error.details and error.request_id. */
async function readProxyMonsterError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const message =
    optionalString(optionalRecord(optionalRecord(payload)?.error)?.message) ??
    `proxy.monster request failed with ${response.status}`;
  if (phase === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, payload);
  }
  return new ProviderRequestError(response.status, message, withRetryAfterSeconds(response, payload));
}
