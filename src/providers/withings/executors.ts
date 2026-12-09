import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { optionalRecord } from "../../core/cast.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { providerInputError, ProviderRequestError, withRetryAfterSeconds } from "../provider-runtime.ts";
import { readWithingsEnvelope } from "./api.ts";
import { withingsApiBaseUrl } from "./constants.ts";
import { fetchWithingsAccountProfile, withingsActionHandlers } from "./runtime.ts";

const service = "withings";

export const executors: ProviderExecutors = defineOAuthProviderExecutors(service, withingsActionHandlers, {
  // The egress host is a hardcoded literal in constants.ts, so the DNS check adds
  // nothing here; URL and redirect guards still apply.
  skipDnsValidation: true,
});

/**
 * Withings serves RPC-style webservices: the path names the service and the
 * operation arrives as an `action` form field. Callers pass the action and its
 * parameters as proxy query values, and this proxy re-encodes them as the form
 * body every Withings call expects.
 *
 * A GET or HEAD request cannot carry a body (fetch rejects one when it builds the
 * Request), so those methods keep the same fields in the query string instead.
 * Withings accepts the `action` and its parameters there too.
 */
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: withingsApiBaseUrl,
  auth: { type: "oauth_bearer" },
  skipDnsValidation: true,
  // Withings reports failures inside a 200 response, so a followed redirect is
  // never the answer a caller asked for: refuse it and let the caller see the 3xx.
  redirect: "manual",
  allowedEndpoint: (endpoint) => /^\/(?:measure|notify|user|v2\/[a-z0-9]+)$/.test(endpoint),
  readError: (response) => readWithingsProxyError(response),
  customizeRequest({ url, headers, body, method, setBody }) {
    const fields = new URLSearchParams(url.search);
    url.search = "";
    if (typeof body === "string") {
      // A caller may already send Withings' own wire format; keep its fields.
      for (const [key, value] of new URLSearchParams(body)) {
        fields.set(key, value);
      }
    } else if (body !== undefined && body !== null) {
      const values = optionalRecord(body);
      if (!values) {
        throw providerInputError("Withings proxy body must be a JSON object or a form-encoded string");
      }
      for (const [key, value] of Object.entries(values)) {
        if (value !== undefined && value !== null && value !== "") {
          fields.set(key, String(value));
        }
      }
    }

    if (method === "GET" || method === "HEAD") {
      url.search = fields.toString();
      setBody(undefined);
      return;
    }
    headers.set("content-type", "application/x-www-form-urlencoded");
    setBody(fields.toString());
  },
  async transport() {
    // A transport may only wrap the base fetch: passing the guarded fetch back in
    // would stack a second guard, and a fresh transport loses the bound policy.
    return createWithingsEnvelopeTransport();
  },
});

/**
 * Wrap the egress fetch so a Withings envelope with a non-zero status becomes a
 * failed proxy response.
 *
 * `defineProviderProxy` only calls `readError` for an HTTP failure, and Withings
 * reports credential errors and throttles inside a 200 response. Wrapping the
 * transport is the one hook that sees the response before the proxy treats it as
 * a success, and throwing a `ProviderRequestError` from it lands in the proxy's
 * normal error mapping.
 */
function createWithingsEnvelopeTransport(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await fetch(input, init);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    // A HEAD response carries no body, so there is no envelope to inspect.
    if (!response.ok || method === "HEAD") {
      // The proxy's own `readError` handles a non-2xx status.
      return response;
    }
    // Clone before reading: the proxy still reads the original body on success.
    try {
      await readWithingsEnvelope(response.clone(), proxyPath(input), "execute");
    } catch (error) {
      // This response never reaches the proxy, so nothing else will release it.
      await response.body?.cancel().catch(() => undefined);
      throw error;
    }
    return response;
  }) as typeof fetch;
}

/** The webservice path a proxy request targets, for error messages. */
function proxyPath(input: RequestInfo | URL): string {
  const url = input instanceof Request ? input.url : String(input);
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** Read a failed proxy response as a Withings error, keeping Retry-After. */
async function readWithingsProxyError(response: Response): Promise<ProviderRequestError> {
  // The proxy only cancels the body when this callback throws, and it returns an
  // error instead, so release the stream here or a 429/503 stays open.
  await response.body?.cancel().catch(() => undefined);
  const details = withRetryAfterSeconds(response);
  // A failed HTTP status comes from an intermediary, so its body is not the
  // Withings envelope; surface the status and keep the retry hint.
  return new ProviderRequestError(
    response.status,
    `Withings request failed with HTTP ${response.status}`,
    details,
    response.status === 429 ? "rate_limited" : undefined,
  );
}

export const credentialValidators: CredentialValidators = {
  oauth2(input, { fetcher, signal }) {
    return fetchWithingsAccountProfile(input.accessToken, fetcher, signal);
  },
};

export { oauth } from "./oauth.ts";
