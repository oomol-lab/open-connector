import type { OAuth2AuthDefinition, ResolvedCredential } from "../core/types.ts";
import type { IProviderLoader } from "../providers/provider-loader.ts";
import type { OAuthClientConfigService } from "./oauth-client-config-service.ts";
import type { OAuthTokenErrorFactory, OAuthTokenResult } from "./oauth-token.ts";

import { ConnectionError } from "../connection-error.ts";
import { optionalRecord, optionalString, stringRecord } from "../core/cast.ts";
import { isOAuthCredentialExpired } from "../credential-resolver.ts";
import { providerFetch } from "../providers/provider-runtime.ts";
import { readOAuthClientConfigMetadata, resolveOAuthClientSnapshot } from "./oauth-client-config-service.ts";
import { readOAuthScopes } from "./oauth-scopes.ts";
import { expiresAtFromLifetime, requestRefreshToken, requestTokenRevocation } from "./oauth-token.ts";

type OAuthCredential = Extract<ResolvedCredential, { authType: "oauth2" }>;

/**
 * What a disconnect did about token revocation at the provider: `done` when the
 * provider's revocation endpoint accepted the token, `failed` when it did not
 * (or could not be reached) — the credential is deleted locally either way —
 * `unsupported` when the provider declares no revocation endpoint or the
 * connection held no OAuth token to revoke, and `skipped` when the caller
 * asked to keep the grant (`revoke: false`) or revocation might affect another connection.
 */
export type OAuthRevocationOutcome = "done" | "failed" | "unsupported" | "skipped";

export interface IOAuthCredentialRefresher {
  refresh(service: string, credential: OAuthCredential): Promise<OAuthCredential>;
  /**
   * Revoke the credential through the provider's revocation protocol: `done` or
   * `unsupported`; a refusal or an unreachable endpoint throws.
   */
  revoke?(service: string, credential: OAuthCredential): Promise<"done" | "unsupported">;
}

/**
 * Refreshes stored OAuth credentials using the user-provided local OAuth app.
 */
export class OAuthCredentialRefreshService implements IOAuthCredentialRefresher {
  private readonly clientConfigs: OAuthClientConfigService;
  private readonly providerLoader?: IProviderLoader;

  constructor(clientConfigs: OAuthClientConfigService, providerLoader?: IProviderLoader) {
    this.clientConfigs = clientConfigs;
    this.providerLoader = providerLoader;
  }

  async refresh(service: string, credential: OAuthCredential): Promise<OAuthCredential> {
    const auth = this.clientConfigs.getOAuthDefinition(service);
    const config = await resolveOAuthClientSnapshot(
      this.clientConfigs,
      service,
      readOAuthClientConfigMetadata(service, credential.metadata),
    );
    if (!config) {
      throw new ConnectionError(
        "oauth_client_config_required",
        `Configure an OAuth client for ${service} before refreshing its token.`,
      );
    }

    const refreshToken = credential.refreshToken ?? "";
    const createError: OAuthTokenErrorFactory = (message, failure) =>
      failure &&
      (failure.errorCode === "invalid_grant" || (service === "github" && failure.errorCode === "bad_refresh_token")) &&
      [200, 400, 401].includes(failure.status)
        ? new ConnectionError("oauth_reauth_required", `OAuth authorization is no longer valid. Reconnect ${service}.`)
        : new ConnectionError("oauth_token_refresh_failed", message);
    const providerOAuth = await this.providerLoader?.loadProviderOAuthRuntime?.(service);
    let refreshed: OAuthTokenResult;
    if (providerOAuth?.refreshAccessToken) {
      refreshed = await providerOAuth.refreshAccessToken({
        refreshToken,
        clientConfig: config,
        metadata: credential.metadata,
        providerSecret: credential.providerSecret,
        fetcher: providerFetch,
        createError,
      });
    } else {
      refreshed = await requestRefreshToken({
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        responseEnvelope: auth.tokenResponseEnvelope,
        refreshToken,
        extraFields: readOAuthRefreshParameters(credential.providerSecret, auth.resource),
        tokenRequestFields: auth.tokenRequestFields,
        tokenEndpointAuthMethod: auth.tokenEndpointAuthMethod,
        tokenRequestFormat: auth.tokenRequestFormat,
        tokenUrl: this.clientConfigs.resolveEndpointUrl(service, auth.refreshTokenUrl ?? auth.tokenUrl, config),
        createError,
      });
    }
    // A provider runtime may report an absolute expiry without a lifetime, or a
    // lifetime without an expiry. Keep a usable lifetime from this response and
    // fall back to the stored one, so dropping it cannot leave a later refresh
    // that omits `expires_in` without any expiry to derive. `expiresAtFromLifetime`
    // is the shared usability rule: non-positive and absurd lifetimes are unusable.
    const expiresIn =
      expiresAtFromLifetime(refreshed.metadata.expires_in) === undefined
        ? credential.metadata.expires_in
        : refreshed.metadata.expires_in;

    const metadata = { ...credential.metadata, ...refreshed.metadata };
    if (service === "notion") {
      const duplicatedTemplateId = optionalString(credential.metadata.duplicated_template_id);
      // Template duplication belongs to the original consent, not token rotation.
      if (duplicatedTemplateId) metadata.duplicated_template_id = duplicatedTemplateId;
    }

    return {
      ...refreshed,
      authType: "oauth2",
      // Providers only return the token they received. Keep the previous one here when a refresh omits it.
      refreshToken: refreshed.refreshToken ?? credential.refreshToken,
      // `expires_in` is optional on a refresh response, and a credential without an
      // expiry is never treated as expired again, so the token silently stops being
      // refreshed and every later call fails once it lapses. Reuse the lifetime the
      // provider last reported instead. Carrying `credential.expiresAt` forward is
      // not an option: a refresh only runs once that timestamp is already past, so
      // the stored token would look expired immediately and refresh on every call.
      expiresAt: refreshed.expiresAt ?? expiresAtFromLifetime(expiresIn),
      providerSecret: refreshed.providerSecret ?? credential.providerSecret,
      profile: {
        ...credential.profile,
        grantedScopes: readOAuthScopes(refreshed.metadata.scope) ?? credential.profile.grantedScopes,
      },
      metadata: {
        ...metadata,
        // Refresh rotates tokens within the existing authorization, including legacy absence.
        oauthAuthorizationId: credential.metadata.oauthAuthorizationId,
        expires_in: expiresIn,
        refreshedAt: new Date().toISOString(),
      },
    };
  }

  /**
   * Revoke the refresh token, or the access token when none was issued, using
   * the client configuration the credential was minted under. The provider
   * determines whether related tokens and the underlying grant are revoked.
   */
  async revoke(service: string, credential: OAuthCredential): Promise<"done" | "unsupported"> {
    let auth: OAuth2AuthDefinition;
    try {
      auth = this.clientConfigs.getOAuthDefinition(service);
    } catch {
      return "unsupported";
    }
    const token = credential.refreshToken || credential.accessToken;
    if (!token) {
      return "unsupported";
    }
    const createError = (message: string): ConnectionError =>
      new ConnectionError("oauth_token_revocation_failed", message);
    const providerOAuth = await this.providerLoader?.loadProviderOAuthRuntime?.(service);
    if (!providerOAuth?.revokeAccessToken && !auth.revocationUrl) return "unsupported";
    const snapshot = readOAuthClientConfigMetadata(service, credential.metadata);
    const config = await resolveOAuthClientSnapshot(this.clientConfigs, service, snapshot);
    if (!config && snapshot?.useDeploymentSecret)
      throw createError("The deployment OAuth client for this grant has changed.");
    if (providerOAuth?.revokeAccessToken) {
      if (!config) throw createError(`Configure an OAuth client for ${service} before revoking its token.`);
      // A failed renewal must not prevent revocation of the tokens we already hold.
      const current =
        credential.refreshToken && isOAuthCredentialExpired(credential, 0)
          ? await this.refresh(service, credential).catch(() => credential)
          : credential;
      await providerOAuth.revokeAccessToken({
        accessToken: current.accessToken,
        refreshToken: current.refreshToken,
        providerMetadata: current.metadata,
        clientConfig: config,
        fetcher: providerFetch,
        createError,
      });
      return "done";
    }
    if (!auth.revocationUrl) return "unsupported";
    let revocationUrl: string;
    if (config) {
      revocationUrl = this.clientConfigs.resolveEndpointUrl(service, auth.revocationUrl, config);
    } else if (auth.revocationUrl.includes("{")) {
      // A templated endpoint ({tenant}) needs the client configuration that
      // filled it in at sign-in; without one there is nowhere to post to.
      throw createError(`Configure an OAuth client for ${service} before revoking its token.`);
    } else {
      revocationUrl = auth.revocationUrl;
    }
    await requestTokenRevocation({
      revocationUrl,
      token,
      tokenTypeHint: credential.refreshToken ? "refresh_token" : "access_token",
      clientId: config?.clientId,
      clientSecret: config?.clientSecret,
      tokenRequestFields: auth.tokenRequestFields,
      tokenEndpointAuthMethod: auth.tokenEndpointAuthMethod,
      createError,
    });
    return "done";
  }
}

function readOAuthRefreshParameters(
  providerSecret: Record<string, unknown> | undefined,
  resource?: string,
): Record<string, string> | undefined {
  const value = optionalRecord(providerSecret?.oauthRefreshParameters);
  const fields = value ? stringRecord(value) : {};
  if (resource) fields.resource = resource;
  return Object.keys(fields).length > 0 ? fields : undefined;
}
