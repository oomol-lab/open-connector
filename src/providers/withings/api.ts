import type { QueryValue } from "../../core/request.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import { optionalNumber, optionalRecord, optionalString } from "../../core/cast.ts";
import { queryParams } from "../../core/request.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderJsonBody,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";
import { withingsApiBaseUrl } from "./constants.ts";

/**
 * Whether a request proves a stored credential (validate) or runs an action
 * (execute). Withings reports a bad token as its own envelope status, so the
 * phase decides whether that becomes a 400 credential error or a 401 action error.
 */
export type WithingsRequestPhase = "validate" | "execute";

interface WithingsActionRequest {
  /** Service action name sent as the `action` form field, such as `getmeas`. */
  action: string;
  /** Service path under the base URL. `measure` and `notify` have no `/v2/` prefix. */
  path: string;
  /** Form fields other than `action`; undefined, null, and empty values are dropped. */
  fields?: Record<string, QueryValue>;
  /** Bearer token for the connected account. Every webservice call carries one. */
  accessToken: string;
  fetcher: ProviderFetch;
  phase: WithingsRequestPhase;
  signal?: AbortSignal;
}

/**
 * Call one Withings webservice and return the unwrapped `body` of its envelope.
 *
 * Every Withings call is a form-encoded POST that answers `{status, body, error}`
 * with HTTP 200 even on failure, so success is decided by `status === 0` and not
 * by the HTTP status. A non-zero status is mapped to a provider error that keeps
 * the numeric status and Withings' own `error` text.
 */
export async function requestWithingsAction(input: WithingsActionRequest): Promise<Record<string, unknown>> {
  const url = new URL(input.path, `${withingsApiBaseUrl}/`);
  // `action` goes last so a field of the same name cannot shadow the RPC action.
  const fields: Record<string, string> = { ...queryParams(input.fields ?? {}), action: input.action };

  const headers: Record<string, string> = {
    "accept": "application/json",
    "content-type": "application/x-www-form-urlencoded",
    "user-agent": providerUserAgent,
    "authorization": `Bearer ${input.accessToken}`,
  };

  return runProviderRequest({ label: "Withings", signal: input.signal }, async (signal) => {
    const response = await input.fetcher(url, {
      method: "POST",
      headers,
      body: new URLSearchParams(fields),
      signal,
    });
    // Withings itself always answers 200 and reports failures in the envelope, so a
    // non-2xx status comes from an intermediary (CDN, gateway) and its body is not
    // the Withings envelope. Read the status before parsing, or a 429 HTML body
    // would be reported as a 502 invalid JSON instead of a retryable rate limit.
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new ProviderRequestError(
        response.status,
        `Withings ${input.path} request failed with HTTP ${response.status}`,
        // Keep Retry-After so the runtime can tell the caller when to retry.
        withRetryAfterSeconds(response),
        response.status === 429 ? "rate_limited" : "provider_error",
      );
    }
    const envelope = await readWithingsEnvelope(response, input.path, input.phase);
    const body = optionalRecord(envelope.body);
    if (!body) {
      throw providerResponseError(`Withings ${input.path} response is missing a body`);
    }
    return body;
  });
}

/** Status families from the Withings "Response Status" table, as [first, last] ranges. */
const withingsAuthenticationStatuses: ReadonlyArray<readonly [number, number]> = [
  [100, 102],
  [200, 200],
  [343, 343],
  [401, 401],
];
const withingsUnauthorizedStatuses: readonly number[] = [214, 277, 2553, 2555];
const withingsInvalidParamStatuses: ReadonlyArray<readonly [number, number]> = [
  [201, 213],
  [216, 218],
  [220, 221],
  [223, 223],
  [225, 225],
  [227, 230],
  [234, 236],
  [238, 238],
  [240, 252],
  [254, 254],
  [260, 267],
  [271, 272],
  [275, 276],
  [283, 288],
  [290, 290],
  [293, 295],
  [297, 297],
  [300, 304],
  [321, 321],
  [323, 353],
  [380, 382],
  [400, 400],
  [501, 511],
  [523, 523],
  [532, 532],
  [3017, 3019],
];

function inStatusRanges(status: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  return ranges.some(([first, last]) => status >= first && status <= last);
}

/**
 * Map a Withings envelope status to an error. Withings documents only error
 * families, never one status per cause, so the families drive the HTTP status:
 * a bad token is a credential problem, bad parameters are invalid input, and
 * anything unrecognized stays an upstream failure.
 *
 * Note: Withings' agent digest (developer.withings.com/llms.md) describes 100 as
 * "no data found"; the API reference's own table and the community clients both
 * put 100..102 in the authentication-failed family, which is what this follows.
 */
function mapWithingsStatus(
  status: number,
  envelope: Record<string, unknown>,
  phase: WithingsRequestPhase,
): ProviderRequestError {
  const detail = optionalString(envelope.error);
  const message = `Withings request failed (status ${status})${detail ? `: ${detail}` : ""}`;

  if (inStatusRanges(status, withingsAuthenticationStatuses)) {
    // A validator run must report a rejected credential as invalid input.
    return phase === "validate" ? providerInputError(message) : new ProviderRequestError(401, message);
  }
  if (withingsUnauthorizedStatuses.includes(status))
    return new ProviderRequestError(403, message, undefined, "provider_error");
  if (inStatusRanges(status, withingsInvalidParamStatuses)) {
    return providerInputError(message);
  }
  if (status === 522) {
    return new ProviderRequestError(504, message);
  }
  if (status === 601) {
    return new ProviderRequestError(429, message);
  }
  // 2554 means the service or action does not exist, which is this connector's
  // bug rather than the caller's, so it shares the generic upstream failure path.
  return providerResponseError(message);
}

/**
 * Inspect a Withings response envelope and throw the provider error it carries.
 *
 * Withings reports failures inside a 200 response, so the proxy must inspect the
 * body the same way the actions do; without this, a credential error or a
 * throttle came back as a successful proxy response. Returns the envelope so a
 * caller can read `body` from it.
 */
export async function readWithingsEnvelope(
  response: Response,
  path: string,
  phase: WithingsRequestPhase,
): Promise<Record<string, unknown>> {
  const payload = await readProviderJsonBody(response, {
    emptyBody: {},
    invalidJsonMessage: `Withings ${path} returned invalid JSON`,
  });
  const envelope = optionalRecord(payload);
  if (!envelope) {
    throw providerResponseError(`Withings ${path} returned an unexpected response body`);
  }
  const status = optionalNumber(envelope.status);
  if (status === undefined) {
    throw providerResponseError(`Withings ${path} response is missing a status`);
  }
  if (status !== 0) {
    throw mapWithingsStatus(status, envelope, phase);
  }
  return envelope;
}
