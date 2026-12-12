import type {
  OAuthAccessTokenRefreshInput,
  OAuthCodeExchangeInput,
  OAuthTokenResult,
} from "../../oauth/oauth-token.ts";
import type { ProviderOAuthRuntime } from "../../oauth/oauth-token.ts";

import {
  compactObject,
  optionalNumber,
  optionalNumberLike,
  optionalRecord,
  optionalScalarString,
  optionalString,
} from "../../core/cast.ts";
import { describeCause, expiresAtFromLifetime } from "../../oauth/oauth-token.ts";
import {
  createProviderTimeout,
  isAbortLikeError,
  ProviderDispatchRequestError,
  providerUserAgent,
  readProviderJsonBody,
} from "../provider-runtime.ts";
import { withingsTokenUrl } from "./constants.ts";

interface WithingsTokenRequest {
  /** Grant-specific form fields; `action=requesttoken` is added here. */
  fields: Record<string, string>;
  tokenUrl: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
  createError(message: string): Error;
}

/**
 * Withings' token endpoint does not follow the RFC 6749 request or response
 * shape: it requires `action=requesttoken` in the form body and answers its own
 * `{status, body}` envelope, with the tokens nested under `body`. The shared
 * `requestAuthorizationCodeToken` / `requestRefreshToken` helpers cannot express
 * either, so both grants go through {@link requestWithingsToken}.
 *
 * Refresh tokens rotate: each refresh returns a new refresh token and the
 * previous one stops working, so the response's `refresh_token` is always
 * carried forward and never replaced with an empty value.
 */
export const oauth: ProviderOAuthRuntime = {
  exchangeCode(input: OAuthCodeExchangeInput): Promise<OAuthTokenResult> {
    return requestWithingsToken({
      fields: {
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: input.redirectUri,
        client_id: input.clientConfig.clientId,
        client_secret: input.clientConfig.clientSecret ?? "",
      },
      tokenUrl: input.tokenUrl,
      fetcher: input.fetcher,
      signal: input.signal,
      createError: input.createError,
    });
  },

  refreshAccessToken(input: OAuthAccessTokenRefreshInput): Promise<OAuthTokenResult> {
    return requestWithingsToken({
      fields: {
        grant_type: "refresh_token",
        refresh_token: input.refreshToken,
        client_id: input.clientConfig.clientId,
        client_secret: input.clientConfig.clientSecret ?? "",
      },
      tokenUrl: withingsTokenUrl,
      fetcher: input.fetcher,
      createError: input.createError,
    });
  },
};

async function requestWithingsToken(input: WithingsTokenRequest): Promise<OAuthTokenResult> {
  const timeout = createProviderTimeout(input.signal);
  try {
    let response: Response;
    try {
      response = await input.fetcher(input.tokenUrl, {
        method: "POST",
        headers: {
          "accept": "application/json",
          "content-type": "application/x-www-form-urlencoded",
          "user-agent": providerUserAgent,
        },
        body: new URLSearchParams({ action: "requesttoken", ...input.fields }),
        signal: timeout.signal,
        redirect: "manual",
      });
    } catch (error) {
      // A dispatch denial keeps its 429 and retryAfterSeconds by being rethrown
      // before the generic mapping, as the shared token helper does.
      if (error instanceof ProviderDispatchRequestError) throw error;
      if (input.signal?.aborted) {
        throw input.createError("Withings token request was cancelled.");
      }
      if (timeout.didTimeout() || isAbortLikeError(error)) {
        throw input.createError("Withings token request timed out.");
      }
      // A rejected fetch has no response to inspect; report the platform cause.
      throw input.createError(`Withings token request failed without an HTTP response: ${describeCause(error)}`);
    }

    let envelope: Record<string, unknown> = {};
    try {
      const payload = await readProviderJsonBody(response, {
        emptyBody: {},
        invalidJsonMessage: "Withings token endpoint returned invalid JSON",
      });
      envelope = optionalRecord(payload) ?? {};
    } catch {
      // A caller abort during the body read must not surface as a malformed
      // response; the fetch above normally rejects first, but this closes the gap.
      if (input.signal?.aborted) {
        throw input.createError("Withings token request was cancelled.");
      }
      envelope = {};
    }

    const body = optionalRecord(envelope.body) ?? {};
    const status = optionalNumber(envelope.status);
    const accessToken = optionalString(body.access_token);
    if (!response.ok || status !== 0 || !accessToken) {
      // Only the numeric status and Withings' own `error` string are reported;
      // the raw body may echo credentials.
      const detail = optionalString(envelope.error);
      throw input.createError(
        `Withings token request failed (HTTP ${response.status}, status ${status ?? "missing"}${detail ? `: ${detail}` : ""}).`,
      );
    }

    return {
      accessToken,
      refreshToken: optionalString(body.refresh_token),
      tokenType: optionalString(body.token_type) ?? "Bearer",
      expiresAt: expiresAtFromLifetime(body.expires_in),
      // Withings reports `userid` and `expires_in` as strings as well as numbers
      // depending on the grant, so both are read as scalars; reading them as
      // numbers would silently drop them from the connection metadata.
      metadata: compactObject({
        // Comma-separated grants as Withings reports them; the shared refresh
        // service reads this field back for display.
        scope: optionalString(body.scope),
        expires_in: optionalNumberLike(body.expires_in),
        userid: optionalScalarString(body.userid),
      }),
    };
  } finally {
    timeout.cleanup();
  }
}
