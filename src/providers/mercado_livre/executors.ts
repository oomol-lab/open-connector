import type { ProviderExecutors, ProviderProxyExecutor, CredentialValidators } from "../../core/types.ts";
import type { OAuthProviderContext } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  runProviderRequest,
  ProviderRequestError,
  encodeNonDotPathSegment,
  providerResponseError,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
} from "../provider-runtime.ts";
import { defaultSiteId, routes } from "./actions.ts";
const apiOrigin = "https://api.mercadolibre.com";

interface MercadoLivreRequest {
  method: string;
  path: string;
  query?: URLSearchParams;
  body?: unknown;
  headers?: Record<string, string>;
}

async function requestMercadoLivre(
  accessToken: string,
  request: MercadoLivreRequest,
  context: ProviderRequestContext,
): Promise<unknown> {
  const url = new URL(apiOrigin);
  url.pathname = request.path;
  if (request.query) url.search = request.query.toString();
  return runProviderRequest({ label: "Mercado Livre", signal: context.signal }, async (signal) => {
    const headers = new Headers(request.headers);
    headers.set("authorization", `Bearer ${accessToken}`);
    headers.set("accept", "application/json");
    if (request.body !== undefined) headers.set("content-type", "application/json");
    const response = await context.fetcher(url, {
      method: request.method,
      headers,
      body: JSON.stringify(request.body),
      signal,
      redirect: "manual",
    });
    const text = await response.text();
    if (response.ok && !text) return null;
    let payload: unknown;
    try {
      payload = JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) => {
        if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value) && context?.source)
          return context.source;
        if (key === "id" && typeof value === "number" && Number.isSafeInteger(value)) return String(value);
        return value;
      });
    } catch {
      if (response.ok) throw providerResponseError("Mercado Livre returned invalid JSON");
    }
    if (!response.ok) {
      const error = optionalRecord(payload);
      const detail = [optionalString(error?.error), optionalString(error?.message)].filter(Boolean).join(": ");
      throw new ProviderRequestError(
        response.status,
        `Mercado Livre HTTP ${response.status}${detail ? ": " + detail : ""}`,
        undefined,
        "provider_error",
      );
    }
    return payload;
  });
}
function buildRequest(route: (typeof routes)[number], input: Record<string, unknown>, userId: string) {
  const actionName = route.name;
  const values: Record<string, unknown> = { site_id: defaultSiteId, ...input, seller: userId };
  const path = route.path
    .split("/")
    .map((part) => {
      if (!part.startsWith(":")) return part;
      const field = part.slice(1);
      return encodeNonDotPathSegment(requiredInputString(values[field], field));
    })
    .join("/");
  const query = new URLSearchParams();
  for (const key of Object.keys(route.query ?? {})) {
    const value = input[key];
    if (value != null) query.set(key, String(value));
  }
  let body: unknown;
  switch (actionName) {
    case "search_my_items":
      if (input.scroll_id) query.set("search_type", "scan");
      break;
    case "search_orders":
      query.set("seller", requiredInputString(userId, "seller"));
      break;
    case "search_questions":
      query.set("seller_id", requiredInputString(userId, "seller_id"));
      query.set("api_version", "4");
      break;
    case "get_question":
      query.set("api_version", "4");
      break;
    case "answer_question": {
      // Keep the numeric wire type without rounding long question IDs.
      const json = JSON as JSON & { rawJSON(value: string): unknown };
      body = { question_id: json.rawJSON(String(input.question_id)), text: input.text };
      break;
    }
    case "create_item":
      body = input.item;
      break;
    case "update_item":
      body = input.changes;
      break;
    case "add_item_description":
    case "update_item_description":
      if (actionName === "update_item_description") query.set("api_version", "2");
      body = { plain_text: input.plain_text };
      break;
  }
  const headers: Record<string, string> = {};
  if (path.startsWith("/shipments/")) headers["x-format-new"] = "true";
  return { method: route.method ?? "GET", path, query, body, headers };
}

export const credentialValidators: CredentialValidators = {
  async oauth2({ accessToken }, context) {
    const me = requiredResponseRecord(
      await requestMercadoLivre(accessToken, { method: "GET", path: "/users/me" }, context),
      "Mercado Livre account",
    );
    const accountId = requiredResponseString(me.id, "Mercado Livre account id");
    if (!/^[1-9][0-9]*$/.test(accountId)) throw providerResponseError("Invalid Mercado Livre account id");
    return { profile: { accountId, displayName: optionalString(me.nickname) ?? "Mercado Livre " + accountId } };
  },
};
export const executors: ProviderExecutors = defineOAuthProviderExecutors(
  "mercado_livre",
  Object.fromEntries(
    routes.map((route) => [
      route.name,
      async (input: Record<string, unknown>, context: OAuthProviderContext) => ({
        data: await requestMercadoLivre(
          context.accessToken,
          buildRequest(route, input, context.accountId ?? ""),
          context,
        ),
      }),
    ]),
  ),
  { skipDnsValidation: true },
);
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "mercado_livre",
  baseUrl: apiOrigin,
  auth: { type: "oauth_bearer" },
  defaultHeaders: { accept: "application/json" },
  skipDnsValidation: true,
});
