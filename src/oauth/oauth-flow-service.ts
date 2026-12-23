import type { ConnectionService } from "../connection-service.ts";
import type { StoredConnection } from "../connection-store.ts";
import type { ResolvedCredential } from "../core/types.ts";
import type { IProviderLoader } from "../providers/provider-loader.ts";
import type { SaasOAuthService } from "../saas/saas-oauth-service.ts";
import type { ISecretCodec } from "../server/secrets/secret-codec-core.ts";
import type {
  ConnectionRequestStore,
  PendingConnectionRequest,
  ConnectionRequest,
} from "../server/storage/connection-request-store.ts";
import type {
  OAuthClientConfig,
  OAuthClientConfigInput,
  OAuthClientConfigService,
  OAuthClientSnapshot,
} from "./oauth-client-config-service.ts";
import type { OAuthTokenResult } from "./oauth-token.ts";
import type { GrantRenewal } from "./provider-grant.ts";

import { createHash, randomBytes } from "node:crypto";
import { ConnectionError } from "../connection-error.ts";
import { normalizeConnectionName } from "../connection-service.ts";
import { optionalRecord, optionalString } from "../core/cast.ts";
import {
  providerFetch,
  ProviderDispatchRequestError,
  withProviderHttpDispatchResult,
} from "../providers/provider-runtime.ts";
import { resolveOAuthClientSnapshot, resolveRequestedOAuthScopes } from "./oauth-client-config-service.ts";
import { readOAuthScopes } from "./oauth-scopes.ts";
import { requestAuthorizationCodeToken } from "./oauth-token.ts";

/**
 * Started OAuth authorization flow returned to the local console.
 */
export type OAuthAuthorizationStart = {
  authorizationUrl: string;
  state: string;
};

export interface OAuthAuthorizationStartInput {
  service: string;
  connectionName?: string;
  /** Stored with the pending state, so the callback can never choose or change the scope of the connection. */
  scope?: string;
  clientConfig?: OAuthClientConfigInput;
  authorizationOptionIds?: string[];
}

export interface OAuthServiceSelection {
  service: string;
  /** Scopes to request. Omit to request the scopes configured for the service. */
  authorizationOptionIds?: string[];
}

export interface OAuthBatchStartInput {
  /** Services to connect. Their order only decides the order of the sign-ins. */
  services: OAuthServiceSelection[];
  /** Name of every new connection. A connection that already has it is replaced and keeps its isolation scope. */
  connectionName?: string;
}

export interface OAuthSignIn {
  /** Reported as `oauthAuthorizationId` by the connections this sign-in creates. */
  state: string;
  services: string[];
}

export interface OAuthBatchStart {
  /** The first sign-in. Each callback continues with the next one. */
  authorizationUrl: string;
  signIns: OAuthSignIn[];
}

export interface OAuthAuthorizationCompleteInput {
  state: string;
  code: string;
  callbackParameters?: Record<string, string>;
  callbackQuery?: string;
  signal?: AbortSignal;
}

/** One connection that a sign-in creates. */
interface OAuthAuthorizationTarget {
  service: string;
  /** Isolation scope the saved connection will carry; fixed when authorization starts. */
  scope?: string;
  retirementGeneration: string;
  memberScopes?: string[];
  clientConfig?: OAuthClientSnapshot;
}

interface PreparedSharedTarget {
  binding: string;
  target: OAuthAuthorizationTarget & { memberScopes: string[] };
}

interface ConfiguredTarget {
  target: OAuthAuthorizationTarget;
  config: OAuthClientConfig;
}

interface PreparedSignIn {
  pending: OAuthAuthorizationState;
  authorizationUrl: string;
}

interface BatchPreview {
  planId: string;
  groups: { services: string[]; requestedScopes: string[]; renewal: boolean }[];
}

function members(pending: OAuthAuthorizationState): OAuthAuthorizationTarget[] {
  return [pending, ...(pending.sharedTargets ?? [])];
}

function planKey(owner: string, id: string): string {
  return (
    "plan-" +
    createHash("sha256")
      .update(JSON.stringify([owner, id]))
      .digest("hex")
  );
}

/**
 * Short-lived OAuth state stored while the browser completes authorization.
 */
export interface OAuthAuthorizationState extends OAuthAuthorizationTarget {
  connectionName?: string;
  /** Other connections that the same sign-in creates under `connectionName`. */
  sharedTargets?: OAuthAuthorizationTarget[];
  renewal?: GrantRenewal;
  connectedServices?: string[];
  /** Sign-in to continue with once this one is complete. */
  remaining?: PreparedSignIn[];
  plan?: PreparedSignIn[];
  clientBinding?: string;
  state: string;
  createdAt: string;
  pkceCodeVerifier?: string;
  // Preserve the authorization request for code exchange; this is not a grant snapshot.
  authorizationScopes?: string[];
  issuer?: string;
  requireIssuer?: boolean;
  /**
   * `redirect_uri` the authorization request carried. The code exchange must
   * repeat it (RFC 6749 §4.1.3) even when the client config changes while the
   * browser is at the provider. Absent on states created before it was recorded.
   */
  redirectUri?: string;
}

type OAuthCredential = Extract<ResolvedCredential, { authType: "oauth2" }>;

interface OAuthFlowServiceOptions {
  clientConfigs: OAuthClientConfigService;
  connections: ConnectionService;
  providerLoader: IProviderLoader;
  states: IOAuthStateStore;
  requests: ConnectionRequestStore;
  stateMaxAgeMs?: number;
  saasOAuth?: SaasOAuthService;
  secretCodec?: ISecretCodec;
  isCustomClientConfigAllowed?: (service: string) => boolean;
}

/**
 * Storage contract for pending OAuth authorization states.
 */
export interface IOAuthStateStore {
  /** Deletes states whose creation timestamp is earlier than the cutoff. */
  deleteCreatedBefore(cutoff: string): Promise<void>;
  set(state: OAuthAuthorizationState): Promise<void>;
  take(state: string): Promise<OAuthAuthorizationState | undefined>;
}

/**
 * Coordinates runtime OAuth authorization and token exchange.
 */
export class OAuthFlowService {
  private readonly clientConfigs: OAuthClientConfigService;
  private readonly connections: ConnectionService;
  private readonly providerLoader: IProviderLoader;
  private readonly states: IOAuthStateStore;
  private readonly requests: ConnectionRequestStore;
  private readonly stateMaxAgeMs: number;
  private readonly saasOAuth?: SaasOAuthService;
  private readonly secretCodec?: ISecretCodec;
  private readonly isCustomClientConfigAllowed: (service: string) => boolean;

  constructor(input: OAuthFlowServiceOptions) {
    this.clientConfigs = input.clientConfigs;
    this.saasOAuth = input.saasOAuth;
    this.connections = input.connections;
    this.providerLoader = input.providerLoader;
    this.states = input.states;
    this.requests = input.requests;
    this.stateMaxAgeMs = input.stateMaxAgeMs ?? 15 * 60 * 1000;
    this.secretCodec = input.secretCodec;
    this.isCustomClientConfigAllowed = input.isCustomClientConfigAllowed ?? (() => false);
  }

  async startAuthorization(input: OAuthAuthorizationStartInput): Promise<OAuthAuthorizationStart> {
    await this.saasOAuth?.assertLocalAuthorization(input.service);
    const { pending, authorizationUrl } = await this.prepareAuthorization(input);
    await this.states.deleteCreatedBefore(new Date(Date.now() - this.stateMaxAgeMs).toISOString());
    await this.states.set(pending);
    return { authorizationUrl, state: pending.state };
  }

  private async prepareBatch(input: OAuthBatchStartInput, sharedGroups: string[][]): Promise<PreparedSignIn[]> {
    const { services, connectionName } = input;
    if (!services.length) throw new OAuthFlowError("invalid_input", "services must not be empty.");
    if (services.length > 32) throw new OAuthFlowError("invalid_input", "Select at most 32 services.");
    const names = new Set(services.map((s) => s.service));
    if (names.size !== services.length)
      throw new OAuthFlowError("invalid_input", "services must not repeat a service.");
    const groupByService = new Map<string, string[]>();
    for (const group of sharedGroups) {
      if (group.length < 2) throw new OAuthFlowError("invalid_input", "Select at least two services per shared group.");
      for (const service of group) {
        if (!names.has(service) || groupByService.has(service))
          throw new OAuthFlowError("invalid_input", "Invalid shared group membership.");
        groupByService.set(service, group);
      }
    }
    const groups = new Map<string, OAuthAuthorizationStartInput[]>();
    for (const selection of services) {
      const { service } = selection;
      await this.saasOAuth?.assertLocalAuthorization(service);
      const shared = groupByService.get(service);
      if (shared) {
        const auth = this.clientConfigs.getOAuthDefinition(service);
        if (
          !["gmail", "googledrive", "googlesheets"].includes(service) ||
          auth.sharedAuthorization !== "google-workspace-v1" ||
          auth.tokenUrl !== "https://oauth2.googleapis.com/token" ||
          auth.issuer
        )
          throw new OAuthFlowError("invalid_input", "This provider does not support shared authorization.");
      }
      const scope = await this.connections.getStoredScope(service, connectionName);
      if (shared && scope !== undefined)
        throw new OAuthFlowError("invalid_input", "Only unscoped connections can share authorization.");
      const key = shared?.[0] ?? service;
      groups.set(key, [...(groups.get(key) ?? []), { ...selection, connectionName, scope }]);
    }
    const plans = await Promise.all(
      [...groups.values()].map(([first, ...rest]) => this.prepareAuthorization(first!, undefined, rest, true)),
    );
    await this.states.deleteCreatedBefore(new Date(Date.now() - this.stateMaxAgeMs).toISOString());
    return plans;
  }

  async previewBatch(input: OAuthBatchStartInput, groups: string[][], owner: string): Promise<BatchPreview> {
    const plan = await this.prepareBatch(input, groups);
    const planId = crypto.randomUUID();
    const { service, connectionName, retirementGeneration, createdAt } = plan[0]!.pending;
    await this.states.set({
      state: planKey(owner, planId),
      service,
      connectionName,
      retirementGeneration,
      createdAt,
      plan,
    });
    return {
      planId,
      groups: plan.map(({ pending }) => ({
        services: members(pending).map((t) => t.service),
        requestedScopes: pending.authorizationScopes ?? [],
        renewal: !!pending.renewal,
      })),
    };
  }

  async confirmBatch(planId: string, owner: string): Promise<OAuthBatchStart> {
    const saved = await this.states.take(planKey(owner, planId));
    if (!saved?.plan || isExpiredOAuthState(saved, this.stateMaxAgeMs))
      throw new OAuthFlowError("invalid_oauth_state", "Preview expired. Review the permissions again.");
    try {
      for (const { pending } of saved.plan) await this.checkBatch(pending);
    } catch (error) {
      if (error instanceof OAuthFlowError && error.code === "invalid_oauth_state")
        throw new ConnectionError("connection_changed", "The authorization plan changed. Preview it again.");
      throw error;
    }
    return this.activateBatch(saved.plan);
  }

  async startBatch(input: OAuthBatchStartInput): Promise<OAuthBatchStart> {
    return this.activateBatch(await this.prepareBatch(input, []));
  }

  private async activateBatch(plan: PreparedSignIn[], connectedServices: string[] = []): Promise<OAuthBatchStart> {
    const [first, ...remaining] = plan;
    await this.states.set({ ...first!.pending, remaining, connectedServices });
    return {
      authorizationUrl: first!.authorizationUrl,
      signIns: plan.map(({ pending }) => ({ state: pending.state, services: members(pending).map((t) => t.service) })),
    };
  }

  async startConnectionRequest(input: OAuthConnectionRequestInput): Promise<OAuthConnectionRequestStart> {
    validateReturnUri(input.returnUri);
    // A SaaS-hosted authorization cannot carry a scope, so a scoped request must stay local instead of silently losing it.
    if (input.scope !== undefined) await this.saasOAuth?.assertLocalAuthorization(input.service);
    const remote = await this.saasOAuth?.start(input);
    if (remote) return remote;
    const requestedScopes = input.authorizationOptionIds;
    if (
      input.target &&
      (input.target.source === "saas" ||
        (input.target.credential.authType !== "oauth2" && input.target.credential.authType !== "oauth_grant"))
    ) {
      throw new OAuthFlowError("unsupported_auth_type", "This connection does not use OAuth.");
    }
    const configured = await this.clientConfigs.getConfig(input.service);
    if (!configured)
      throw new OAuthFlowError("oauth_client_config_required", `Configure an OAuth client for ${input.service} first.`);
    const config = this.clientConfigs.normalizeConfig(input.service, {
      ...configured,
      requestedScopes: requestedScopes ?? configured.requestedScopes,
      extra: { ...configured.extra, ...input.extra },
      secretExtra: { ...configured.secretExtra, ...input.secretExtra },
    });
    config.clientRef = configured.clientRef;
    const connectionName = input.target?.connectionName ?? input.connectionName ?? crypto.randomUUID();
    const { pending, authorizationUrl } = await this.prepareAuthorization(
      {
        service: input.service,
        connectionName,
        scope: input.scope,
      },
      config,
    );
    const request: PendingConnectionRequest = {
      ...pending,
      connectionName,
      connectionRequestId: crypto.randomUUID(),
      owner: input.owner,
      expiresAt: new Date(Date.parse(pending.createdAt) + 10 * 60_000).toISOString(),
      returnUri: input.returnUri,
      target: input.target ? { id: input.target.id, revision: input.target.revision } : undefined,
    };
    await this.requests.create(request);
    return {
      authorizationUrl,
      stateHandle: pending.state,
      connectionRequestId: request.connectionRequestId,
      status: "initiated",
      expiresAt: request.expiresAt,
    };
  }

  /** Omit `owner` for the operator view of every request. */
  async getConnectionRequest(id: string, owner?: string): Promise<ConnectionRequest | undefined> {
    return this.requests.get(id, owner);
  }

  /** Fail every open request of one owner, including a callback already in flight, so it cannot store its connection. */
  async cancelPendingRequests(owner: string): Promise<number> {
    return this.requests.cancelPending(owner);
  }

  async rejectAuthorization(state: string, denied: boolean, issuer?: string): Promise<string | undefined> {
    const pending = await this.requests.claim(state);
    if (!pending) return undefined;
    try {
      assertOAuthIssuer(pending, issuer);
    } catch (error) {
      if (error instanceof OAuthFlowError) {
        await this.requests.fail(pending.connectionRequestId, error.code, error.message);
      }
      throw error;
    }
    await this.requests.fail(
      pending.connectionRequestId,
      denied ? "invalid_input" : "provider_error",
      denied ? "Authorization was denied." : "OAuth connection failed.",
    );
    return callbackReturnUri(
      pending,
      "error",
      denied ? "invalid_input" : "provider_error",
      denied ? "Authorization was denied." : "OAuth connection failed.",
    );
  }

  /**
   * Ends a runtime authorization (`POST /api/oauth/authorizations`) that the
   * provider refused, so a later callback for the same state cannot complete
   * it. Returns false when no such authorization was pending (unknown, or
   * already completed or refused by another callback).
   */
  async discardAuthorization(state: string, issuer?: string): Promise<boolean> {
    const pending = await this.states.take(state);
    if (!pending) return false;
    assertOAuthIssuer(pending, issuer);
    return true;
  }

  private async prepareAuthorization(
    input: OAuthAuthorizationStartInput,
    requestConfig?: OAuthClientConfig,
    shared: OAuthAuthorizationStartInput[] = [],
    batch = false,
  ): Promise<{ pending: OAuthAuthorizationState; authorizationUrl: string }> {
    const { service } = input;
    const connectionName = normalizeConnectionName(input.connectionName);
    this.connections.assertProviderAvailable(service);
    const retirementGeneration = await this.connections.getRetirementGeneration(service, connectionName);
    const auth = this.clientConfigs.getOAuthDefinition(service);
    const config =
      requestConfig ??
      (input.clientConfig
        ? this.resolveCustomClientConfig(service, input.clientConfig)
        : await this.requireConfig(service));

    const now = new Date();
    const state = crypto.randomUUID();
    const pkceCodeVerifier = auth.pkce ? createPkceCodeVerifier() : undefined;
    const renewal = shared.length
      ? await this.connections.grantRenewal([service, ...shared.map((s) => s.service)], connectionName)
      : undefined;
    if (renewal && renewal.clientId !== config.clientId)
      throw new ConnectionError(
        "connection_changed",
        "Restore the original Google OAuth client to reconnect this group.",
      );
    const sharedServices = await Promise.all(shared.map((selection) => this.prepareSharedTarget(selection, renewal)));
    const clientBinding = batch ? this.getSignInKey(config, input.scope) : undefined;
    if (sharedServices.some((item) => item.binding !== clientBinding))
      throw new OAuthFlowError("invalid_input", "The selected OAuth clients cannot share a sign-in.");
    const scopes = this.memberScopes(input, config, renewal);
    const authorizationScopes = [
      ...new Set([...scopes, ...sharedServices.flatMap(({ target }) => target.memberScopes)]),
    ];
    const redirectUri = this.clientConfigs.expectedRedirectUri(service, config);
    const pending: OAuthAuthorizationState = {
      service,
      connectionName,
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      retirementGeneration,
      clientBinding,
      renewal,
      memberScopes: shared.length ? scopes : undefined,
      sharedTargets: shared.length > 0 ? sharedServices.map(({ target }) => target) : undefined,
      state,
      createdAt: now.toISOString(),
      pkceCodeVerifier,
      issuer: auth.issuer,
      requireIssuer: auth.requireIssuer,
      redirectUri,
      clientConfig: input.clientConfig
        ? config
        : (this.clientConfigs.snapshotReferencedClient(config) ?? (requestConfig || auth.issuer ? config : undefined)),
    };

    const authorizationUrl = new URL(this.clientConfigs.resolveEndpointUrl(service, auth.authorizationUrl, config));
    for (const [key, value] of Object.entries(auth.authorizationParams ?? {})) {
      authorizationUrl.searchParams.set(key, value);
    }
    if (auth.resource) authorizationUrl.searchParams.set("resource", auth.resource);
    setAuthorizationParam(authorizationUrl, auth.authorizationRequestFields?.clientId, "client_id", config.clientId);
    setAuthorizationParam(authorizationUrl, auth.authorizationRequestFields?.redirectUri, "redirect_uri", redirectUri);
    setAuthorizationParam(authorizationUrl, auth.authorizationRequestFields?.responseType, "response_type", "code");
    setAuthorizationParam(authorizationUrl, auth.authorizationRequestFields?.state, "state", state);
    const scopeField = auth.authorizationRequestFields?.scope;
    const scopeParameterName = typeof scopeField === "string" ? scopeField : "scope";
    if (scopeField !== false) {
      if (authorizationScopes.length > 0) {
        authorizationUrl.searchParams.set(scopeParameterName, authorizationScopes.join(auth.scopeSeparator ?? " "));
      } else {
        // An explicit empty selection must also remove a scope baked into the endpoint URL.
        authorizationUrl.searchParams.delete(scopeParameterName);
      }
    }
    if (pkceCodeVerifier) {
      authorizationUrl.searchParams.set("code_challenge", createPkceCodeChallenge(pkceCodeVerifier));
      authorizationUrl.searchParams.set("code_challenge_method", auth.pkce?.method ?? "S256");
    }

    const providerOAuth = await this.providerLoader.loadProviderOAuthRuntime?.(service);
    const resolvedAuthorizationUrl = providerOAuth?.buildAuthorizationUrl
      ? await withProviderHttpDispatchResult({ operation: "oauth", service }, () =>
          providerOAuth.buildAuthorizationUrl!({
            authorizationUrl,
            clientConfig: { ...config, requestedScopes: authorizationScopes },
            now,
          }),
        )
      : authorizationUrl.toString();

    const sentScope = new URL(resolvedAuthorizationUrl).searchParams.get(scopeParameterName);
    pending.authorizationScopes = readOAuthScopes(sentScope) ?? [];

    return {
      authorizationUrl: resolvedAuthorizationUrl,
      pending,
    };
  }

  private memberScopes(
    input: OAuthAuthorizationStartInput,
    config: OAuthClientConfig,
    renewal?: GrantRenewal,
  ): string[] {
    const { service, authorizationOptionIds } = input;
    const auth = this.clientConfigs.getOAuthDefinition(service);
    const saved = renewal?.members.find((member) => member.service === service)?.requestedScopes;
    const selected = authorizationOptionIds ?? saved;
    if (selected) return resolveRequestedOAuthScopes(auth, selected);
    const defaults = this.clientConfigs.getEffectiveScopes(service, config);
    if (!renewal) return defaults;
    // Older grants recorded only the union. Never replay it or expand to newly configured defaults.
    const prior = new Set(renewal.legacyScopes);
    return resolveRequestedOAuthScopes(
      auth,
      defaults.filter((scope) => prior.has(scope)),
    );
  }

  /** What a service that joins the sign-in of another one needs when that sign-in completes. */
  private async prepareSharedTarget(
    input: OAuthAuthorizationStartInput,
    renewal?: GrantRenewal,
  ): Promise<PreparedSharedTarget> {
    const { service, scope, connectionName } = input;
    this.connections.assertProviderAvailable(service);
    const config = await this.requireConfig(service);
    return {
      binding: this.getSignInKey(config, scope),
      target: {
        service,
        scope,
        retirementGeneration: await this.connections.getRetirementGeneration(service, connectionName),
        clientConfig: this.clientConfigs.snapshotReferencedClient(config),
        memberScopes: this.memberScopes(input, config, renewal),
      },
    };
  }

  /**
   * Services with the same key can connect with one token: a vendor that allows it, the same app and endpoints, and
   * the same isolation scope, so that no permission crosses into another scope.
   */
  private getSignInKey(config: OAuthClientConfig, scope: string | undefined): string {
    const { service, clientId, clientSecret } = config;
    const auth = this.clientConfigs.getOAuthDefinition(service);
    return createHash("sha256")
      .update(
        JSON.stringify([
          auth.sharedAuthorization ?? service,
          auth.resource,
          auth.issuer,
          auth.revocationUrl,
          auth.refreshTokenUrl,
          auth.tokenRequestFormat,
          auth.tokenRequestFields,
          auth.scopeSeparator,
          auth.authorizationRequestFields,
          config.extra,
          config.secretExtra,
          config.clientRef,
          !!this.clientConfigs.snapshotReferencedClient(config),
          scope,
          clientId,
          clientSecret,
          this.clientConfigs.expectedRedirectUri(service, config),
          this.clientConfigs.resolveEndpointUrl(service, auth.authorizationUrl, config),
          this.clientConfigs.resolveEndpointUrl(service, auth.tokenUrl, config),
          auth.tokenEndpointAuthMethod,
          auth.authorizationParams,
          auth.pkce,
        ]),
      )
      .digest("hex");
  }

  private async checkBatch(pending: OAuthAuthorizationState): Promise<ConfiguredTarget[]> {
    if (pending.sharedTargets) {
      const current = await this.connections.grantRenewal(
        members(pending).map((m) => m.service),
        pending.connectionName,
      );
      if (
        current?.id !== pending.renewal?.id ||
        current?.revision !== pending.renewal?.revision ||
        current?.members.some(
          (m, i) => m.id !== pending.renewal?.members[i]?.id || m.revision !== pending.renewal.members[i]?.revision,
        )
      )
        throw new ConnectionError("connection_changed", "The shared grant changed. Preview it again.");
    }
    return Promise.all(
      members(pending).map(async (target) => {
        const { service, scope, retirementGeneration } = target;
        await this.saasOAuth?.assertLocalAuthorization(service);
        const config = await this.clientConfigs.getConfig(service);
        if (
          !config ||
          this.getSignInKey(config, scope) !== pending.clientBinding ||
          (await this.connections.getRetirementGeneration(service, pending.connectionName)) !== retirementGeneration ||
          (await this.connections.getStoredScope(service, pending.connectionName)) !== scope
        )
          throw new OAuthFlowError("invalid_oauth_state", "The OAuth client or connection changed. Connect again.");

        return { target, config: { ...config, requestedScopes: pending.authorizationScopes } };
      }),
    );
  }

  private async requireConfig(service: string, snapshot?: OAuthClientSnapshot): Promise<OAuthClientConfig> {
    const config = await resolveOAuthClientSnapshot(this.clientConfigs, service, snapshot);
    if (!config) {
      throw new OAuthFlowError("oauth_client_config_required", `Configure an OAuth client for ${service} first.`);
    }
    return config;
  }

  async completeAuthorization(
    input: OAuthAuthorizationCompleteInput,
  ): Promise<{ service: string; connected: true; returnUri?: string; nextAuthorizationUrl?: string }> {
    const request = await this.requests.claim(input.state);
    const pending = request ?? (await this.states.take(input.state));
    if (!pending || pending.plan || typeof pending.retirementGeneration !== "string") {
      throw new OAuthFlowError("invalid_oauth_state", "OAuth state is missing or expired.");
    }
    if (!request && isExpiredOAuthState(pending, this.stateMaxAgeMs)) {
      throw new OAuthFlowError("invalid_oauth_state", "OAuth state is missing or expired.");
    }

    const completed = pending.connectedServices ?? [];
    const group = members(pending).map((m) => m.service);
    const batchFailure = (error: ConnectionError | OAuthFlowError, failedService?: string) =>
      new OAuthBatchError(error, {
        failedService,
        failedGroup: group,
        connectedServices: completed,
        remainingServices: pending.remaining?.flatMap(({ pending }) => members(pending).map((m) => m.service)) ?? [],
      });
    try {
      assertOAuthIssuer(pending, input.callbackParameters?.iss);
      const auth = this.clientConfigs.getOAuthDefinition(pending.service);
      const getAuthorizedConfig = async ({ service, clientConfig }: OAuthAuthorizationTarget) => {
        const saved = await this.requireConfig(service, clientConfig);
        return { ...saved, requestedScopes: pending.authorizationScopes ?? saved.requestedScopes };
      };
      const batch = pending.clientBinding ? await this.checkBatch(pending) : undefined;
      const config = batch?.[0]?.config ?? (await getAuthorizedConfig(pending));
      const redirectUri = pending.redirectUri ?? this.clientConfigs.expectedRedirectUri(pending.service, config);
      const tokenUrl = this.clientConfigs.resolveEndpointUrl(pending.service, auth.tokenUrl, config);
      const createError = (message: string): OAuthFlowError =>
        new OAuthFlowError("oauth_token_exchange_failed", message);
      const providerOAuth = await this.providerLoader.loadProviderOAuthRuntime?.(pending.service);
      let tokenResponse: OAuthTokenResult;
      tokenResponse = await withProviderHttpDispatchResult(
        {
          operation: "oauth",
          service: pending.service,
          connectionId: request?.target?.id,
        },
        async () => {
          if (providerOAuth?.exchangeCode) {
            return providerOAuth.exchangeCode({
              code: input.code,
              codeVerifier: pending.pkceCodeVerifier,
              state: pending.state,
              callbackQuery: input.callbackQuery,
              callbackParameters: input.callbackParameters,
              clientConfig: config,
              redirectUri,
              tokenUrl,
              fetcher: providerFetch,
              signal: input.signal,
              createError,
            });
          } else {
            return requestAuthorizationCodeToken({
              code: input.code,
              state: pending.state,
              clientId: config.clientId,
              clientSecret: config.clientSecret,
              redirectUri,
              responseEnvelope: auth.tokenResponseEnvelope,
              tokenRequestFields: auth.tokenRequestFields,
              tokenEndpointAuthMethod: auth.tokenEndpointAuthMethod,
              tokenRequestFormat: auth.tokenRequestFormat,
              tokenUrl,
              extraFields: createTokenExtraFields(
                pending,
                auth.tokenRequestCallbackParameters,
                input.callbackParameters,
                auth.resource,
              ),
              signal: input.signal,
              createError,
            });
          }
        },
      );
      const refreshParameters = readCallbackParameters(auth.tokenRequestCallbackParameters, input.callbackParameters);
      const providerSecret = mergeOAuthProviderSecret(tokenResponse.providerSecret, refreshParameters);
      const snapshot = pending.clientConfig ?? (pending.sharedTargets ? config : undefined);
      const oauthCredential: OAuthCredential = {
        authType: "oauth2" as const,
        ...tokenResponse,
        profile: {
          accountId: "oauth2",
          displayName: "OAuth Credential",
          grantedScopes: readOAuthScopes(tokenResponse.metadata.scope) ?? [],
        },
        providerSecret,
        metadata: {
          ...tokenResponse.metadata,
          // Bind the stored credential to the callback that completed this consent.
          oauthAuthorizationId: pending.state,
          oauthClientId: config.clientId,
          oauthClientExtra: config.extra,
          oauthClientSecretExtra: config.secretExtra,
          oauthClientConfig: snapshot && {
            ...snapshot,
            requestedScopes: config.requestedScopes,
          },
        },
      };

      if (request) {
        const credential = await this.connections.prepareOAuthCredential(
          pending.service,
          oauthCredential,
          input.signal,
        );
        input.signal?.throwIfAborted();
        const appId = await this.requests.complete(request, credential, input.signal);
        if (!appId) {
          // The scope was deleted while the provider issued this grant: end the grant instead of leaving it live.
          if ((await this.requests.get(request.connectionRequestId))?.errorCode === "scope_deleted") {
            await this.connections.revokeUnstoredCredential(pending.service, credential);
            throw new OAuthFlowError("scope_deleted", "The scope was deleted during authorization.");
          }
          if (request.target) {
            try {
              await this.connections.getStoredConnection(request.target.id);
            } catch (error) {
              if (error instanceof ConnectionError && error.code === "connection_not_found")
                throw new OAuthFlowError("app_not_found", "App not found.");
              throw error;
            }
          }
          throw new OAuthFlowError("request_key_conflict", "The connection changed during authorization.");
        }
        await this.connections.connectionSaved(appId);
      } else if (batch && pending.sharedTargets) {
        const validated = await Promise.all(
          batch.map(async ({ target }) => {
            try {
              const credential = await this.connections.prepareOAuthCredential(
                target.service,
                oauthCredential,
                input.signal,
              );
              const subject = optionalString(optionalRecord(credential.metadata.currentAccount)?.sub);
              if (!subject || credential.metadata.providerAccountVerified !== true)
                throw new OAuthFlowError("invalid_oauth_state", "Google did not verify the account.");
              return {
                name: normalizeConnectionName(pending.connectionName),
                service: target.service,
                generation: target.retirementGeneration,
                requestedScopes: target.memberScopes,
                profile: credential.profile,
                subject,
              };
            } catch (error) {
              if (error instanceof ConnectionError || error instanceof OAuthFlowError)
                throw batchFailure(error, target.service);
              throw error;
            }
          }),
        );
        if (validated.some((member) => member.subject !== validated[0]!.subject))
          throw new OAuthFlowError("invalid_oauth_state", "Shared services must verify the same Google account.");
        input.signal?.throwIfAborted();
        await this.checkBatch(pending);
        oauthCredential.profile.accountId = validated[0]!.subject;
        oauthCredential.metadata.currentAccount = { sub: validated[0]!.subject };
        await this.connections.saveGrant(oauthCredential, validated, pending.renewal);
      } else {
        try {
          await this.connections.setOAuthCredential(
            pending.service,
            oauthCredential,
            pending.connectionName,
            input.signal,
            pending.retirementGeneration,
            pending.scope,
          );
        } catch (error) {
          if (error instanceof ConnectionError && error.code === "connection_retired")
            await this.connections.revokeUnstoredCredential(pending.service, oauthCredential);
          throw error;
        }
      }
      const next = pending.remaining?.length
        ? await this.activateBatch(pending.remaining, [...completed, ...group])
        : undefined;
      return {
        service: pending.service,
        connected: true,
        nextAuthorizationUrl: next?.authorizationUrl,
        ...(request?.returnUri ? { returnUri: callbackReturnUri(request, "success") } : {}),
      };
    } catch (error) {
      if (error instanceof ProviderDispatchRequestError) {
        if (!request) throw error;
        await this.requests.fail(request.connectionRequestId, "rate_limited", error.message);
        throw new OAuthCallbackError(
          "rate_limited",
          error.message,
          callbackReturnUri(request, "error", "rate_limited", error.message),
          error,
        );
      }
      if (request) {
        const code =
          error instanceof OAuthFlowError &&
          ["app_not_found", "request_key_conflict", "scope_deleted"].includes(error.code)
            ? error.code
            : "provider_error";
        const message = "OAuth connection failed.";
        await this.requests.fail(request.connectionRequestId, code, message);
        throw new OAuthCallbackError(code, message, callbackReturnUri(request, "error", code, message), error);
      }
      if (
        pending.clientBinding &&
        !(error instanceof OAuthBatchError) &&
        (error instanceof OAuthFlowError || error instanceof ConnectionError)
      )
        throw batchFailure(error, pending.sharedTargets ? undefined : pending.service);
      throw error;
    }
  }

  private resolveCustomClientConfig(service: string, input: OAuthClientConfigInput): OAuthClientConfig {
    if (!this.isCustomClientConfigAllowed(service)) {
      throw new OAuthFlowError(
        "oauth_custom_app_not_allowed",
        `Custom OAuth apps are not enabled for ${service} on this runtime.`,
      );
    }
    if (!this.secretCodec?.encrypted) {
      throw new OAuthFlowError(
        "oauth_custom_app_encryption_required",
        "Configure OOMOL_CONNECT_ENCRYPTION_KEY before using a custom OAuth app.",
      );
    }
    return this.clientConfigs.normalizeConfig(service, input);
  }
}

function mergeOAuthProviderSecret(
  providerSecret: Record<string, unknown> | undefined,
  refreshParameters: Record<string, string>,
): Record<string, unknown> | undefined {
  if (Object.keys(refreshParameters).length === 0) {
    return providerSecret;
  }
  return {
    ...providerSecret,
    oauthRefreshParameters: refreshParameters,
  };
}

function setAuthorizationParam(
  url: URL,
  fieldName: string | false | undefined,
  defaultFieldName: string,
  value: string,
): void {
  if (fieldName !== false) {
    url.searchParams.set(fieldName ?? defaultFieldName, value);
  }
}

function createTokenExtraFields(
  state: OAuthAuthorizationState,
  parameterNames: readonly string[] | undefined,
  callbackParameters: Record<string, string> | undefined,
  resource?: string,
): Record<string, string> | undefined {
  const fields = readCallbackParameters(parameterNames, callbackParameters);
  if (resource) fields.resource = resource;
  if (state.pkceCodeVerifier) fields.code_verifier = state.pkceCodeVerifier;
  return Object.keys(fields).length > 0 ? fields : undefined;
}

function readCallbackParameters(
  parameterNames: readonly string[] | undefined,
  values: Record<string, string> | undefined,
): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const name of parameterNames ?? []) {
    const value = values?.[name];
    if (value) fields[name] = value;
  }
  return fields;
}

function isExpiredOAuthState(state: OAuthAuthorizationState, maxAgeMs: number): boolean {
  const createdAt = Date.parse(state.createdAt);
  return !Number.isFinite(createdAt) || Date.now() - createdAt > maxAgeMs;
}

function createPkceCodeVerifier(): string {
  return randomBytes(48).toString("base64url");
}

function createPkceCodeChallenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier).digest("base64url");
}

/**
 * Error with a stable code suitable for HTTP responses.
 */
export class OAuthFlowError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export class OAuthBatchError extends OAuthFlowError {
  readonly details: {
    failedService?: string;
    failedGroup: string[];
    connectedServices: string[];
    remainingServices: string[];
  };
  constructor(error: ConnectionError | OAuthFlowError, details: OAuthBatchError["details"]) {
    super(error.code, details.failedService ? `${details.failedService}: ${error.message}` : error.message);
    this.details = details;
  }
}

export interface OAuthConnectionRequestInput {
  connectionName?: string;
  service: string;
  owner: string;
  /** Isolation scope for the new connection. A reconnect keeps the scope of its target. */
  scope?: string;
  signal?: AbortSignal;
  target?: StoredConnection;
  returnUri?: string;
  authorizationOptionIds?: string[];
  extra?: Record<string, unknown>;
  secretExtra?: Record<string, string>;
}

export interface OAuthConnectionRequestStart {
  authorizationUrl: string;
  stateHandle: string;
  connectionRequestId: string;
  status: "initiated";
  expiresAt: string;
}

export function validateReturnUri(value?: string): void {
  if (!value) return;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OAuthFlowError("invalid_input", "returnUri must be a valid URL.");
  }
  if (!["http:", "https:", "oomol:"].includes(url.protocol)) {
    throw new OAuthFlowError("invalid_input", "returnUri scheme is not allowed.");
  }
}

export class OAuthCallbackError extends OAuthFlowError {
  readonly returnUri?: string;
  constructor(code: string, message: string, returnUri: string | undefined, cause: unknown) {
    super(code, message);
    this.returnUri = returnUri;
    this.cause = cause;
  }
}

export function callbackReturnUri(
  pending: Pick<PendingConnectionRequest, "returnUri" | "service">,
  status: "success" | "error",
  code?: string,
  message?: string,
): string | undefined {
  if (!pending.returnUri) return undefined;
  const url = new URL(pending.returnUri);
  url.searchParams.set("status", status);
  url.searchParams.set("service", pending.service);
  if (code) url.searchParams.set("code", code);
  if (message) url.searchParams.set("message", message);
  return url.toString();
}

/** Check both successful and refused authorization responses before using provider-supplied data. */
function assertOAuthIssuer(pending: OAuthAuthorizationState, issuer: string | undefined): void {
  if (pending.issuer && ((issuer !== undefined && issuer !== pending.issuer) || (pending.requireIssuer && !issuer))) {
    throw new OAuthFlowError("invalid_oauth_issuer", "OAuth authorization server identity does not match.");
  }
}
