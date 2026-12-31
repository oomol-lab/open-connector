import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderOAuthRuntime } from "../../oauth/oauth-token.ts";
import type { OAuthProviderContext } from "../provider-executors.ts";
import type { Route } from "./actions.ts";

import {
  looseArray,
  optionalNumberLike,
  optionalRecord,
  optionalString,
  optionalStringArray,
} from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  providerInputError,
  providerResponseError,
  ProviderRequestError,
  providerUserAgent,
  readProviderJsonBody,
  readProviderErrorBody,
  runProviderRequest,
} from "../provider-runtime.ts";
import { routes } from "./actions.ts";
const headers = { "accept": "application/json", "user-agent": providerUserAgent };

function numericId(value: unknown) {
  const id = optionalNumberLike(value);
  return id != null && Number.isSafeInteger(id) && id > 0 && String(id) === String(value) ? String(id) : undefined;
}

function storeId(value: unknown) {
  const id = numericId(value);
  if (!id) throw providerResponseError("Missing or invalid Nuvemshop store ID");
  return id;
}

const api = "https://api.nuvemshop.com.br";
function storePath(id: unknown) {
  return "/2026-11/" + storeId(id);
}

// Link targets and quoted parameters can both contain separators.
function splitLinks(value: string, separator: string) {
  const parts: string[] = [];
  let closing = "";
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (closing) {
      if (closing === '"' && char === "\\") i++;
      else if (char === closing) closing = "";
    } else if (char === "<") closing = ">";
    else if (char === '"') closing = '"';
    else if (char === separator) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts;
}

function nextPage(link: string | null) {
  if (!link) return undefined;
  for (const entry of splitLinks(link, ",")) {
    const [target, ...params] = splitLinks(entry, ";");
    if (!target?.startsWith("<") || !target.endsWith(">")) continue;
    if (!params.some((param) => param === 'rel="next"' || param === "rel=next")) continue;
    const url = URL.parse(target.slice(1, -1));
    const page = numericId(url?.searchParams.get("page"));
    if (page) return Number(page);
  }
  return undefined;
}

function buildRequest(route: Route, input: Record<string, unknown>) {
  const action = route.name;
  if (action === "update_stock_price") {
    const groups = looseArray(input.body);
    if (groups.reduce<number>((count, group) => count + looseArray(optionalRecord(group)?.variants).length, 0) > 50) {
      throw providerInputError("Update at most 50 variants across all products per request");
    }
  }
  const pathname = route.path
    .split("/")
    .map((part) => {
      if (!part.startsWith(":")) return part;
      const key = part.slice(1);
      const value = input[key];
      if (value == null || value === "" || value === "." || value === "..") throw providerInputError("Invalid " + key);
      return encodePathSegment(value);
    })
    .join("/");
  const params = new URLSearchParams();
  for (const key of Object.keys(route.query ?? {})) {
    if (input[key] != null) params.set(key, String(input[key]));
  }
  return {
    method: route.method,
    path: params.size ? pathname + "?" + params.toString() : pathname,
    body:
      action === "create_tracking_event"
        ? {
            address: null,
            geolocation: null,
            happened_at: null,
            estimated_delivery_at: null,
            ...optionalRecord(input.body),
          }
        : route.body
          ? input.body
          : undefined,
  };
}

export const oauth: ProviderOAuthRuntime = {
  buildAuthorizationUrl({ authorizationUrl, clientConfig }) {
    const id = numericId(clientConfig.clientId);
    if (!id) throw providerInputError("Enter the numeric Nuvemshop application ID");
    authorizationUrl.pathname = "/apps/" + id + "/authorize";
    return authorizationUrl.href;
  },
};
export const credentialValidators: CredentialValidators = {
  async oauth2({ metadata }) {
    const accountId = storeId(metadata.user_id);
    return { profile: { accountId, displayName: "Nuvemshop #" + accountId } };
  },
};
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "nuvemshop",
  baseUrl: api,
  auth: { type: "oauth_bearer" },
  defaultHeaders: headers,
  skipDnsValidation: true,
  customizeRequest({ credential, url, endpoint, headers }) {
    const prefix = storePath(credential?.authType === "oauth2" ? credential.profile.accountId : undefined);
    if (headers.has("authentication")) throw providerInputError("Authentication header is not allowed");
    if (endpoint.startsWith("/")) url.pathname = prefix + url.pathname;
    else if (!url.pathname.startsWith(prefix + "/"))
      throw providerInputError("Use a path within the connected Nuvemshop store");
  },
});
function execute(route: Route, input: Record<string, unknown>, context: OAuthProviderContext) {
  const request = buildRequest(route, input);
  const url = api + storePath(context.accountId) + request.path;
  return runProviderRequest({ label: "Nuvemshop", signal: context.signal }, async (signal) => {
    const requestHeaders = new Headers(headers);
    requestHeaders.set("authorization", "Bearer " + context.accessToken);
    if (request.body !== undefined) requestHeaders.set("content-type", "application/json");
    const response = await context.fetcher(url, {
      method: request.method,
      headers: requestHeaders,
      body: JSON.stringify(request.body),
      signal,
    });
    if (!response.ok) {
      const { status } = response;
      if (status === 404 && (route.name === "list_orders" || route.name === "list_abandoned_checkouts")) {
        await response.body?.cancel().catch(() => undefined);
        return { data: [] };
      }
      let message = "Nuvemshop " + route.name + " failed (HTTP " + status + ")";
      if (status === 400 || status === 422) {
        const error = optionalRecord(await readProviderErrorBody(response, "Nuvemshop", signal));
        const fields = Object.entries(error ?? {}).flatMap(
          ([key, value]) => optionalStringArray(value)?.map((item) => key + ": " + item) ?? [],
        );
        const detail = optionalString(error?.description) ?? (fields.join("; ") || optionalString(error?.message));
        if (detail) message += ": " + detail;
      } else {
        await response.body?.cancel().catch(() => undefined);
      }
      throw new ProviderRequestError(
        status,
        message,
        undefined,
        status === 401 || status === 403 ? "provider_error" : undefined,
      );
    }
    const data = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "Nuvemshop returned invalid JSON",
    });
    return {
      data,
      totalCount: optionalNumberLike(response.headers.get("x-total-count")),
      nextPage: nextPage(response.headers.get("link")),
    };
  });
}
export const executors: ProviderExecutors = defineOAuthProviderExecutors(
  "nuvemshop",
  Object.fromEntries(
    routes.map((route) => [
      route.name,
      (input: Record<string, unknown>, context: OAuthProviderContext) => execute(route, input, context),
    ]),
  ),
  { skipDnsValidation: true },
);
