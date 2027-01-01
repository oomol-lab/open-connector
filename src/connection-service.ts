import type { CatalogStore, RuntimeProviderDefinition } from "./catalog-store.ts";
import type {
  IConnectionStore,
  StoredConnection,
  StoredLocalConnection,
  StoredSaasConnection,
  SaasConnectionReference,
} from "./connection-store.ts";
import type { ConnectionGrantTarget } from "./core/action-policy.ts";
import type { ProviderHttpDispatchOptions } from "./core/provider-http-dispatch.ts";
import type { ScopeFilter } from "./core/scope.ts";
import type {
  ApiKeyAuthDefinition,
  AuthType,
  CredentialDefinition,
  CredentialProfile,
  CredentialValidationResult,
  CredentialValidatorOptions,
  CustomCredentialAuthDefinition,
  OAuthCredential,
  ResolvedCredential,
  RuntimeLogger,
} from "./core/types.ts";
import type { MarketplacePricing, MarketplaceService } from "./marketplace/marketplace-service.ts";
import type { IOAuthCredentialRefresher, OAuthRevocationOutcome } from "./oauth/oauth-credential-refresh-service.ts";
import type { GrantMember, GrantRenewal } from "./oauth/provider-grant.ts";
import type { IProviderLoader } from "./providers/provider-loader.ts";

import { ConnectionError } from "./connection-error.ts";
import { optionalRecord, optionalString } from "./core/cast.ts";
import { normalizeCredentialValues } from "./core/credential-fields.ts";
import { apiKeyCredentialFields } from "./core/provider-setup.ts";
import { CredentialResolver, isOAuthCredentialExpired } from "./credential-resolver.ts";
import { readOAuthScopes } from "./oauth/oauth-scopes.ts";
import { GrantRefreshInProgress } from "./oauth/provider-grant.ts";
import {
  providerFetch,
  ProviderDispatchRequestError,
  withProviderHttpDispatchResult,
} from "./providers/provider-runtime.ts";

export const defaultConnectionName = "default";
const connectionNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

/**
 * Connection summary returned to the local console.
 */
export interface ConnectionSummary {
  id: string;
  service: string;
  connectionName: string;
  authType: AuthType | "marketplace";
  configured: boolean;
  /** Known credential state; token expiry alone does not require new consent when refresh is available. */
  status?: "active" | "reauth_required";
  virtual: boolean;
  default: boolean;
  profile: CredentialProfile;
  /** Opaque isolation scope the connection was stored with; absent for an unscoped connection. */
  scope?: string;
  /** Completed OAuth consent state; absent for legacy and non-OAuth connections. */
  oauthAuthorizationId?: string;
  notion?: { duplicatedTemplateId: string };
  marketplace?: { id: string; pricing: MarketplacePricing };
  saas?: StoredSaasConnection["reference"];
}

export interface ManagedConnectionSummary extends ConnectionSummary {
  status: "active" | "reauth_required";
  comment: string | null;
}

/** Request body for local credential connections. */
export interface ConnectWithCredentialInput {
  connectionName?: string;
  values?: Record<string, unknown>;
  signal?: AbortSignal;
  expectedConnection?: StoredConnection;
  comment?: string | null;
  /** Stores the connection in this isolation scope. Reusing a name that belongs to another scope is rejected. */
  scope?: string;
}

export interface ConnectWithoutAuthInput {
  connectionName?: string;
}

interface ConnectionServiceOptions {
  providerHttpDispatch?: ProviderHttpDispatchOptions;
  catalog: CatalogStore;
  oauthCredentials?: IOAuthCredentialRefresher;
  providerLoader: IProviderLoader;
  store: IConnectionStore;
  logger?: RuntimeLogger;
  marketplace?: MarketplaceService;
  /** Runs after local credentials have been saved. */
  onConnected?: (summary: ConnectionSummary, credential: ResolvedCredential) => Promise<void>;
}

interface DisconnectOptions {
  /**
   * `true` also requests OAuth token revocation at the provider once the credential is
   * deleted here, and the answer's `revoked` says how that went. Omitted or
   * `false` (the default) deletes the credential alone and answers `skipped` —
   * the right call when another connection of the same account shares the
   * grant at the provider, where revoking would end the one that stays.
   */
  revoke?: boolean;
  /** Only disconnect a connection of this scope: a row of another scope is never read, revoked or deleted. */
  within?: ScopeFilter;
}

export interface DisconnectedConnectionSummary {
  service: string;
  connectionName: string;
  configured: false;
  /** What the disconnect did about the grant at the provider; see {@link OAuthRevocationOutcome}. */
  revoked: OAuthRevocationOutcome;
}

export type ResolvedConnection = LocalResolvedConnection | MarketplaceResolvedConnection | SaasResolvedConnection;

interface LocalResolvedConnection {
  source: "local";
  summary?: ConnectionSummary;
  credential?: ResolvedCredential;
}

interface MarketplaceResolvedConnection {
  source: "marketplace";
  summary: ConnectionSummary;
}

interface SaasResolvedConnection {
  source: "saas";
  summary: ManagedConnectionSummary;
  reference: SaasConnectionReference;
}

interface ApiKeyCredentialValidationInput {
  apiKey: string;
  values: Record<string, string>;
}

interface CustomCredentialValidationInput {
  values: Record<string, string>;
}

interface CredentialRuntimeData {
  profile: CredentialProfile;
  metadata: Record<string, unknown>;
}

interface PreviousCredentialRuntimeData {
  profile: CredentialProfile;
  metadata: Record<string, unknown>;
}

type CredentialValidatorCall = () => Promise<CredentialValidationResult | void> | undefined;

/**
 * Coordinates local provider connection state.
 *
 * No-auth providers are treated as virtual connections so open-source users can
 * run public actions without configuration.
 */
export class ConnectionService {
  private readonly providerHttpDispatch?: ProviderHttpDispatchOptions;
  private readonly catalog: CatalogStore;
  private readonly credentials: CredentialResolver;
  private readonly oauthCredentials?: IOAuthCredentialRefresher;
  private readonly providerLoader: IProviderLoader;
  private readonly store: IConnectionStore;
  private readonly logger?: RuntimeLogger;
  private readonly marketplace?: MarketplaceService;
  private readonly onConnected?: ConnectionServiceOptions["onConnected"];

  constructor(input: ConnectionServiceOptions) {
    this.providerHttpDispatch = input.providerHttpDispatch;
    this.catalog = input.catalog;
    this.oauthCredentials = input.oauthCredentials;
    this.providerLoader = input.providerLoader;
    this.store = input.store;
    this.credentials = new CredentialResolver(input);
    this.logger = input.logger;
    this.marketplace = input.marketplace;
    this.onConnected = input.onConnected;
  }

  /** `within` limits every lookup to one scope; omit it only for operator views. */
  async listConnections(services?: ReadonlySet<string>, within?: ScopeFilter): Promise<ConnectionSummary[]> {
    return this.summarizeConnections(await this.store.list(within), services, within);
  }

  async listConsoleConnections(): Promise<ConnectionSummary[]> {
    const rows = await this.store.list();
    const groups = new Map<string, string[]>();
    const byId = new Map<string, string[]>();
    for (const row of rows) {
      if (row.source === "saas" || row.credential.authType !== "oauth_grant") continue;
      const { grantId } = row.credential;
      const services = groups.get(grantId) ?? [];
      services.push(row.service);
      groups.set(grantId, services);
      byId.set(row.id, services);
    }
    const summaries = await this.summarizeConnections(rows);
    return summaries.map((summary) => {
      const siblings = byId.get(summary.id)?.filter((service) => service !== summary.service);
      return siblings?.length ? { ...summary, sharedWith: siblings } : summary;
    });
  }

  private async summarizeConnections(
    configured: StoredConnection[],
    services?: ReadonlySet<string>,
    within?: ScopeFilter,
  ): Promise<ConnectionSummary[]> {
    const configuredByService = new Map<string, StoredConnection[]>();
    for (const connection of configured) {
      if (services && !services.has(connection.service)) continue;
      const serviceConnections = configuredByService.get(connection.service) ?? [];
      serviceConnections.push(connection);
      configuredByService.set(connection.service, serviceConnections);
    }

    const preferences = within?.scope === undefined ? await this.loadProviderPreferences() : new Map<string, boolean>();
    return this.catalog.providers.flatMap((provider) =>
      !services || services.has(provider.service)
        ? this.summarizeProviderConnections(provider, configuredByService.get(provider.service) ?? [], preferences)
        : [],
    );
  }

  async listConnectionsByService(service: string, within?: ScopeFilter): Promise<ConnectionSummary[]> {
    const provider = this.getProvider(service);
    const connections = (await this.store.list(within)).filter((connection) => connection.service === service);
    const preferences = within?.scope === undefined ? await this.loadProviderPreferences() : new Map<string, boolean>();
    return this.summarizeProviderConnections(provider, connections, preferences);
  }

  /**
   * List one provider's connections: the stored ones, or the virtual no-auth entry when there are
   * none, with the Marketplace entry appended after whatever already answers for the provider.
   * Only the first entry is the default.
   */
  private summarizeProviderConnections(
    provider: RuntimeProviderDefinition,
    connections: readonly StoredConnection[],
    preferences: ReadonlyMap<string, boolean>,
  ): ConnectionSummary[] {
    if (connections.length > 0) {
      const stored = connections.map((connection) =>
        connection.source === "saas"
          ? this.createManagedConnectionSummary(connection)
          : this.createConfiguredConnectionSummary(
              provider,
              connection.id,
              connection.connectionName,
              connection.credential,
              connection.scope,
            ),
      );
      const marketplace = this.createMarketplaceConnectionSummary(provider, preferences);
      return marketplace ? [...stored, marketplace] : stored;
    }

    const marketplace = this.createMarketplaceConnectionSummary(provider, preferences, true);
    if (this.supportsAuth(provider, "no_auth")) {
      const noAuth = this.createNoAuthConnectionSummary(provider, defaultConnectionName);
      const secondaryMarketplace = this.createMarketplaceConnectionSummary(provider, preferences);
      return secondaryMarketplace ? [noAuth, secondaryMarketplace] : [noAuth];
    }
    return marketplace ? [marketplace] : [];
  }

  /** Read which providers the operator enabled in the Marketplace, keyed by service id. */
  private async loadProviderPreferences(): Promise<ReadonlyMap<string, boolean>> {
    return new Map(
      ((await this.marketplace?.listProviderPreferences()) ?? []).map((item) => [item.service, item.enabled]),
    );
  }

  async listAuthenticatedServices(services: string[], within?: ScopeFilter): Promise<string[]> {
    const configured = await this.store.list(within);
    const authenticated = new Set(
      configured
        .filter((connection) => connection.source === "saas" || connection.credential.authType !== "no_auth")
        .map((connection) => connection.service),
    );
    if (within?.scope === undefined) {
      const preferences = await this.loadProviderPreferences();
      for (const service of this.marketplace?.getSnapshot()?.actionsByService.keys() ?? []) {
        if (preferences.get(service) === true) authenticated.add(service);
      }
    }
    return services.filter((service) => authenticated.has(service));
  }

  async getConnectionSummary(
    service: string,
    connectionName?: string,
    connectionId?: string,
    within?: ScopeFilter,
  ): Promise<ConnectionSummary | undefined> {
    const provider = this.getProvider(service);
    const stored = await this.selectStoredConnection(service, connectionName, connectionId, within);
    const name = stored?.connectionName ?? normalizeConnectionName(connectionName);
    const marketplace =
      connectionId || within?.scope !== undefined
        ? undefined
        : await this.resolveMarketplaceSummary(provider, connectionName, Boolean(stored));
    if (marketplace) return marketplace;
    if (!stored && connectionName && !this.supportsAuth(provider, "no_auth")) {
      throw new ConnectionError("connection_not_found", `${service} connection not found: ${name}.`);
    }

    if (stored?.source === "saas") return this.createManagedConnectionSummary(stored);
    return stored
      ? this.createConfiguredConnectionSummary(provider, stored.id, name, stored.credential, stored.scope)
      : this.supportsAuth(provider, "no_auth")
        ? this.createNoAuthConnectionSummary(provider, name)
        : undefined;
  }

  async resolveConnection(
    service: string,
    connectionName?: string,
    connectionId?: string,
    within?: ScopeFilter,
  ): Promise<ResolvedConnection> {
    const provider = this.getProvider(service);
    const stored = await this.selectStoredConnection(service, connectionName, connectionId, within);
    const name = stored?.connectionName ?? normalizeConnectionName(connectionName);
    const marketplace =
      connectionId || within?.scope !== undefined
        ? undefined
        : await this.resolveMarketplaceSummary(provider, connectionName, Boolean(stored));
    if (marketplace) return { source: "marketplace", summary: marketplace };
    if (!stored && connectionName && !this.supportsAuth(provider, "no_auth")) {
      throw new ConnectionError("connection_not_found", `${service} connection not found: ${name}.`);
    }

    if (stored?.source === "saas")
      return { source: "saas", summary: this.createManagedConnectionSummary(stored), reference: stored.reference };
    let credential = stored ? await this.credentials.resolve(stored) : undefined;
    credential ??= this.supportsAuth(provider, "no_auth") ? { authType: "no_auth" } : undefined;
    const summary = stored
      ? this.createConfiguredConnectionSummary(provider, stored.id, name, credential!, stored.scope)
      : credential
        ? this.createNoAuthConnectionSummary(provider, name)
        : undefined;

    return {
      source: "local",
      summary,
      credential,
    };
  }

  async getCredential(service: string, connectionName?: string): Promise<ResolvedCredential | undefined> {
    const provider = this.getProvider(service);
    const name = normalizeConnectionName(connectionName);
    const stored = await this.store.get(service, name);
    if (stored?.source === "saas")
      throw new ConnectionError("unsupported_auth_type", "SaaS credentials are not available locally.");
    if (stored) {
      return this.credentials.resolve(stored);
    }

    if (connectionName && !this.supportsAuth(provider, "no_auth")) {
      throw new ConnectionError("connection_not_found", `${service} connection not found: ${name}.`);
    }

    return this.supportsAuth(provider, "no_auth") ? { authType: "no_auth" } : undefined;
  }

  /**
   * Return a per-request credential scope for one connection name.
   *
   * The returned object resolves each service at most once and caches the
   * promise, so a provider that asks twice - a credential-derived base URL plus
   * an auth header, for example - costs one store read and one OAuth refresh
   * check. Caching the promise rather than its value replays a rejection
   * identically instead of retrying it.
   */
  forConnection(connectionName?: string): Pick<ConnectionService, "getCredential"> {
    const resolved = new Map<string, Promise<ResolvedCredential | undefined>>();
    return {
      getCredential: (service: string) => {
        let credential = resolved.get(service);
        if (!credential) {
          credential = this.getCredential(service, connectionName);
          resolved.set(service, credential);
        }
        return credential;
      },
    };
  }

  async connectWithoutAuth(service: string, input: ConnectWithoutAuthInput = {}): Promise<ConnectionSummary> {
    const provider = this.getAvailableProvider(service);
    if (!this.supportsAuth(provider, "no_auth")) {
      throw new ConnectionError("unsupported_auth_type", `${service} does not support no_auth.`);
    }

    return this.createNoAuthConnectionSummary(provider, normalizeConnectionName(input.connectionName));
  }

  async connectWithApiKey(service: string, input: ConnectWithCredentialInput): Promise<ConnectionSummary> {
    const provider = this.getAvailableProvider(service);
    if (!this.supportsAuth(provider, "api_key")) {
      throw new ConnectionError("unsupported_auth_type", `${service} does not support api_key.`);
    }

    const auth = this.getApiKeyDefinition(provider);
    const values = normalizeCredentialValues({
      fields: apiKeyCredentialFields(auth),
      values: input.values ?? {},
      createError: (message) => new ConnectionError("invalid_input", message),
    });
    const apiKey = values.apiKey;

    const credential: ResolvedCredential = {
      authType: "api_key",
      apiKey,
      values,
      ...this.buildCredentialRuntimeData(
        provider,
        "api_key",
        apiKeyCredentialFields(auth),
        values,
        await this.validateApiKeyCredential(service, { apiKey, values }, input.signal),
      ),
    };
    return this.saveCredential(provider, credential, input);
  }

  async connectWithCustomCredential(service: string, input: ConnectWithCredentialInput): Promise<ConnectionSummary> {
    const provider = this.getAvailableProvider(service);
    if (!this.supportsAuth(provider, "custom_credential")) {
      throw new ConnectionError("unsupported_auth_type", `${service} does not support custom_credential.`);
    }

    const auth = this.getCustomCredentialDefinition(provider);
    const values = normalizeCredentialValues({
      fields: auth.fields,
      values: input.values ?? {},
      preserveSecrets: true,
      createError: (message) => new ConnectionError("invalid_input", message),
    });
    const credential: ResolvedCredential = {
      authType: "custom_credential",
      values,
      ...this.buildCredentialRuntimeData(
        provider,
        "custom_credential",
        auth.fields,
        values,
        await this.validateCustomCredential(service, { values }, input.signal),
      ),
    };
    return this.saveCredential(provider, credential, input);
  }

  async setOAuthCredential(
    service: string,
    credential: OAuthCredential,
    connectionNameInput?: string,
    signal?: AbortSignal,
    retirementGeneration?: string,
    scope?: string,
  ): Promise<ConnectionSummary> {
    const connectionName = normalizeConnectionName(connectionNameInput);
    const generation = retirementGeneration ?? (await this.store.getRetirementGeneration(service, connectionName));
    const storedCredential = await this.prepareOAuthCredential(service, credential, signal);
    const stored = await this.store.setIfCurrentGeneration(
      service,
      connectionName,
      storedCredential,
      generation,
      scope,
    );
    if (!stored)
      throw new ConnectionError("connection_retired", "The connection was disconnected during authorization.");
    await this.connectionSaved(stored.id);
    return this.createStoredConnectionSummary(
      this.getAvailableProvider(service),
      stored.id,
      connectionName,
      storedCredential,
      scope,
    );
  }

  async grantRenewal(services: string[], name?: string): Promise<GrantRenewal | undefined> {
    if (!this.store.grants) throw new ConnectionError("oauth_refresh_unavailable", "Shared OAuth storage unavailable.");
    return this.store.grants.renewal(services, normalizeConnectionName(name));
  }

  async saveGrant(credential: OAuthCredential, members: GrantMember[], renewal?: GrantRenewal): Promise<void> {
    if (!this.store.grants) throw new ConnectionError("oauth_refresh_unavailable", "Shared OAuth storage unavailable.");
    const ids = renewal
      ? await this.store.grants.renew(credential, members, renewal)
      : await this.store.grants.create(credential, members);
    if (!this.onConnected) return;
    await Promise.all(
      ids.map(async (id, index) => {
        const member = members[index]!;
        try {
          const resolved = {
            ...credential,
            profile: member.profile,
            metadata: {
              ...credential.metadata,
              providerAccountVerified: true,
              currentAccount: { sub: member.subject },
            },
          };
          await this.onConnected!(
            this.createStoredConnectionSummary(this.getProvider(member.service), id, member.name, resolved),
            resolved,
          );
        } catch {
          this.logger?.warn(
            { service: member.service, connectionId: id },
            "OAuth connection committed but notification failed",
          );
        }
      }),
    );
  }

  /** The facts a runtime grant is checked against, for callers that only hold a connection id. */
  async getConnectionGrantTarget(id: string): Promise<ConnectionGrantTarget> {
    const stored = await this.store.getById(id);
    return stored && stored.source !== "saas" && stored.scope !== undefined ? { id, scope: stored.scope } : { id };
  }

  async getStoredConnectionMetadata(
    service: string,
    connectionName?: string,
  ): Promise<{ scope?: string; comment?: string }> {
    const stored = await this.store.get(service, normalizeConnectionName(connectionName));
    const credential = stored?.credential;
    const comment = credential && credential.authType !== "no_auth" ? credential.metadata.connectionComment : undefined;
    return { scope: stored?.scope, comment: typeof comment === "string" ? comment : undefined };
  }

  /** The scope a connection was stored with, for operator paths that replace a connection by name. */
  async getStoredScope(service: string, connectionName?: string): Promise<string | undefined> {
    return (await this.store.get(service, normalizeConnectionName(connectionName)))?.scope;
  }

  /** Capture the durable disconnect fence before sending the user to the provider. */
  async getRetirementGeneration(service: string, connectionName?: string): Promise<string> {
    return this.store.getRetirementGeneration(service, normalizeConnectionName(connectionName));
  }

  async prepareOAuthCredential(
    service: string,
    credential: OAuthCredential,
    signal?: AbortSignal,
  ): Promise<OAuthCredential> {
    const provider = this.getAvailableProvider(service);
    if (!this.supportsAuth(provider, "oauth2")) {
      throw new ConnectionError("unsupported_auth_type", `${service} does not support oauth2.`);
    }

    const validation = await this.validateOAuthCredential(service, credential, signal);
    this.assertNotCancelled(signal);
    return {
      ...credential,
      ...this.mergeCredentialRuntimeData(provider, "oauth2", credential, validation),
    };
  }

  private async selectStoredConnection(
    service: string,
    name: string | undefined,
    id: string | undefined,
    within: ScopeFilter | undefined,
  ): Promise<StoredConnection | undefined> {
    if (!id) return this.store.get(service, normalizeConnectionName(name), within);
    const connection = await this.getStoredConnection(id, within);
    if (
      connection.service !== service ||
      (name !== undefined && connection.connectionName !== normalizeConnectionName(name))
    )
      throw new ConnectionError(
        "connection_not_found",
        "The selected connection does not match this provider or alias.",
      );
    return connection;
  }

  async getStoredConnection(id: string, within?: ScopeFilter): Promise<StoredConnection> {
    const connection = await this.store.getById(id, within);
    if (!connection) throw new ConnectionError("connection_not_found", "Connection not found.");
    return connection;
  }

  /** The stored connections of a scope, including ones whose provider has left the catalog. */
  async listStoredConnections(within: ScopeFilter): Promise<StoredConnection[]> {
    return this.store.list(within);
  }

  async listManagedConnections(within?: ScopeFilter): Promise<ManagedConnectionSummary[]> {
    return (await this.store.list(within)).map((stored) => this.createManagedConnectionSummary(stored));
  }

  async getManagedConnection(id: string, within?: ScopeFilter): Promise<ManagedConnectionSummary> {
    return this.createManagedConnectionSummary(await this.getStoredConnection(id, within));
  }

  private createManagedConnectionSummary(stored: StoredConnection): ManagedConnectionSummary {
    if (stored.source === "saas")
      return {
        id: stored.id,
        service: stored.service,
        connectionName: stored.connectionName,
        authType: "oauth2",
        configured: true,
        virtual: false,
        default: stored.connectionName === defaultConnectionName,
        profile: stored.profile,
        status: stored.status,
        comment: stored.comment,
        saas: stored.reference,
      };
    const credential = stored.credential;
    return {
      status: "active",
      ...this.createConfiguredConnectionSummary(
        this.getProvider(stored.service),
        stored.id,
        stored.connectionName,
        credential,
        stored.scope,
      ),
      comment:
        credential.authType !== "no_auth" && typeof credential.metadata.connectionComment === "string"
          ? credential.metadata.connectionComment
          : null,
    };
  }

  private async saveCredential(
    provider: RuntimeProviderDefinition,
    credential: Exclude<ResolvedCredential, { authType: "no_auth" }>,
    input: ConnectWithCredentialInput,
  ): Promise<ConnectionSummary> {
    const expected = input.expectedConnection;
    if (expected?.source === "saas")
      throw new ConnectionError(
        "unsupported_auth_type",
        "Use the original source when reconnecting a SaaS connection.",
      );
    const previousComment =
      expected?.credential.authType !== "no_auth" ? expected?.credential.metadata.connectionComment : undefined;
    if (input.comment !== undefined || previousComment !== undefined) {
      credential.metadata.connectionComment = input.comment === undefined ? previousComment : input.comment;
    }
    this.assertNotCancelled(input.signal);
    const connectionName = normalizeConnectionName(input.connectionName);
    const stored = expected
      ? await this.replaceCredential(expected, credential)
      : await this.store.set(provider.service, connectionName, credential, input.scope);
    await this.connectionSaved(stored.id);
    return this.createStoredConnectionSummary(provider, stored.id, stored.connectionName, credential, stored.scope);
  }

  /** Notify integrations only after a local connection has been durably saved. */
  async connectionSaved(connectionId: string): Promise<void> {
    if (!this.onConnected) return;
    const stored = await this.getStoredConnection(connectionId);
    if (stored.source === "saas" || stored.credential.authType === "no_auth") return;
    const summary = this.createStoredConnectionSummary(
      this.getProvider(stored.service),
      stored.id,
      stored.connectionName,
      stored.credential,
      stored.scope,
    );
    await this.onConnected(
      summary,
      stored.credential.authType === "oauth_grant" ? await this.credentials.resolve(stored) : stored.credential,
    );
  }

  private async replaceCredential(
    expected: StoredLocalConnection,
    credential: ResolvedCredential,
  ): Promise<StoredConnection> {
    if (!(await this.store.updateCredential({ ...expected, credential }))) {
      throw new ConnectionError("connection_changed", "The connection changed during authorization.");
    }
    return { ...expected, credential };
  }

  async disconnect(
    service: string,
    connectionNameInput?: string,
    options: DisconnectOptions = {},
  ): Promise<(ConnectionSummary & { revoked: OAuthRevocationOutcome }) | DisconnectedConnectionSummary> {
    const connectionName = normalizeConnectionName(connectionNameInput);
    // The credential is read before the delete and revoked after it: a delete the store
    // refuses (a row bound to active Trigger subscriptions) then ends nothing at the provider,
    // where revoking first would leave a dead grant behind a row that stays.
    let stored: StoredConnection | undefined;
    if (options.revoke === true || options.within) {
      try {
        stored = await this.store.get(service, connectionName, options.within);
      } catch (error) {
        this.logger?.warn({ service, connectionName, error: describeError(error) }, "oauth token revocation skipped");
        throw error;
      }
      if (!stored && options.within)
        throw new ConnectionError("app_not_found", `${service} connection ${connectionName} was not found.`);
    }
    return this.credentials.withDisconnect(stored?.id, async () => {
      if (stored && stored.source !== "saas" && stored.credential.authType === "oauth2") {
        const credential = stored.credential;
        const refresh = this.credentials.getPendingRefresh(stored);
        if (refresh) {
          // A failed early refresh can leave the original access token usable for revocation.
          const refreshed = await refresh.catch(() => credential);
          const current = await this.store.get(service, connectionName, options.within);
          if (
            current?.source === "saas" ||
            current?.id !== stored.id ||
            current.credential.authType !== "oauth2" ||
            current.credential.accessToken !== refreshed.accessToken ||
            current.credential.refreshToken !== refreshed.refreshToken ||
            current.credential.metadata.oauthAuthorizationId !== refreshed.metadata.oauthAuthorizationId
          ) {
            throw new ConnectionError("connection_changed", "The connection changed before it could be disconnected.");
          }
          stored = current;
        }
      }
      const reference = stored?.credential?.authType === "oauth_grant" ? stored.credential : undefined;
      const owner = reference && options.revoke ? crypto.randomUUID() : undefined;
      // Retry only contention with the last member's refresh. Keep the original binding fence.
      for (let attempt = 0; ; attempt++) {
        try {
          await this.store.delete(service, connectionName, stored, owner);
          break;
        } catch (error) {
          if (!(error instanceof GrantRefreshInProgress) || attempt >= 5) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
        }
      }
      let revoked: OAuthRevocationOutcome = "skipped";
      if (owner && reference && this.store.grants) {
        const grant = await this.store.grants.revoking(reference.grantId, owner);
        if (grant) {
          revoked = await this.revokeDeletedCredential(service, connectionName, grant, options.within);
          await this.store.grants.revoked(reference.grantId, owner, revoked === "failed");
        }
      } else if (options.revoke === true) {
        revoked = await this.revokeDeletedCredential(service, connectionName, stored?.credential, options.within);
      }
      const provider = this.catalog.providers.find((provider) => provider.service === service);
      if (provider && this.supportsAuth(provider, "no_auth")) {
        return { ...(await this.connectWithoutAuth(service, { connectionName })), revoked };
      }

      return { service, connectionName, configured: false, revoked };
    });
  }

  /** End a grant that was issued but never stored, such as one whose scope was deleted during authorization. */
  async revokeUnstoredCredential(service: string, credential: OAuthCredential): Promise<void> {
    try {
      if (await this.hasGoogleSibling(service, credential)) return;
      await this.oauthCredentials?.revoke?.(service, credential);
    } catch (error) {
      this.logger?.warn({ service, error: describeError(error) }, "oauth token revocation failed");
    }
  }

  // Google revocation can affect other clients in the same project. Client IDs alone
  // cannot prove isolation. Skip if another local Google connection might be the same user.
  private async hasGoogleSibling(service: string, credential: OAuthCredential, within?: ScopeFilter): Promise<boolean> {
    const services = this.catalog.providers
      .filter((p) =>
        p.auth?.some((auth) => auth.type === "oauth2" && auth.tokenUrl === "https://oauth2.googleapis.com/token"),
      )
      .map((p) => p.service);
    if (!services.includes(service)) return false;
    const rows = this.store.revocationCandidates
      ? await this.store.revocationCandidates(services, within)
      : within
        ? undefined
        : await this.store.list();
    if (!rows) return true;
    const subject = optionalString(optionalRecord(credential.metadata.currentAccount)?.sub);
    return rows.some((row) => {
      if (
        !services.includes(row.service) ||
        row.source === "saas" ||
        (row.credential.authType !== "oauth2" && row.credential.authType !== "oauth_grant")
      )
        return false;
      const other = optionalString(optionalRecord(row.credential.metadata.currentAccount)?.sub);
      return !subject || !other || other === subject;
    });
  }

  /**
   * End the grant at the provider once its credential is deleted here, so a
   * disconnected provider does not keep an app it no longer sees authorized.
   * Best effort by design: a provider that refuses or cannot be reached is
   * logged, and the connection the caller asked to remove is gone either way.
   */
  private async revokeDeletedCredential(
    service: string,
    connectionName: string,
    credential: StoredLocalConnection["credential"] | undefined,
    within?: ScopeFilter,
  ): Promise<OAuthRevocationOutcome> {
    const refresher = this.oauthCredentials;
    if (!refresher?.revoke) {
      return "unsupported";
    }
    const logContext = { service, connectionName };
    if (credential?.authType !== "oauth2") {
      return "unsupported";
    }
    try {
      if (await this.hasGoogleSibling(service, credential, within)) return "skipped";
      const outcome = await refresher.revoke(service, credential);
      this.logger?.info({ ...logContext, revoked: outcome }, "oauth token revocation completed");
      return outcome;
    } catch (error) {
      this.logger?.warn(
        {
          ...logContext,
          errorCode: error instanceof ConnectionError ? error.code : "oauth_token_revocation_failed",
          error: describeError(error),
        },
        "oauth token revocation failed",
      );
      return "failed";
    }
  }

  private createConfiguredConnectionSummary(
    provider: RuntimeProviderDefinition,
    id: string,
    connectionName: string,
    credential: StoredLocalConnection["credential"],
    scope?: string,
  ): ConnectionSummary {
    if (credential.authType === "no_auth") {
      return {
        ...this.createNoAuthConnectionSummary(provider, connectionName),
        id,
        virtual: false,
        ...(scope === undefined ? {} : { scope }),
      };
    }

    return this.createStoredConnectionSummary(provider, id, connectionName, credential, scope);
  }

  private createStoredConnectionSummary(
    provider: RuntimeProviderDefinition,
    id: string,
    connectionName: string,
    credential: Exclude<StoredLocalConnection["credential"], { authType: "no_auth" }>,
    scope?: string,
  ): ConnectionSummary {
    const summary: ConnectionSummary = {
      id,
      service: provider.service,
      connectionName,
      authType: credential.authType === "oauth_grant" ? "oauth2" : credential.authType,
      configured: true,
      status:
        (credential.authType === "oauth_grant" && credential.metadata.oauthReauthRequired === true) ||
        (credential.authType === "oauth2" &&
          (credential.metadata.oauthReauthRequired === true ||
            (!credential.refreshToken && isOAuthCredentialExpired(credential))))
          ? "reauth_required"
          : "active",
      virtual: false,
      default: connectionName === defaultConnectionName,
      profile: credential.profile,
      ...(scope === undefined ? {} : { scope }),
    };
    // Credential metadata also contains client secrets. Expose only explicitly allowed fields.
    if (
      (credential.authType === "oauth2" || credential.authType === "oauth_grant") &&
      typeof credential.metadata.oauthAuthorizationId === "string"
    ) {
      summary.oauthAuthorizationId = credential.metadata.oauthAuthorizationId;
    }
    if (provider.service === "notion" && credential.authType === "oauth2") {
      const duplicatedTemplateId = optionalString(credential.metadata.duplicated_template_id);
      if (duplicatedTemplateId) summary.notion = { duplicatedTemplateId };
    }
    return summary;
  }

  private createNoAuthConnectionSummary(
    provider: RuntimeProviderDefinition,
    connectionName: string,
  ): ConnectionSummary {
    return {
      id: `${provider.service}:${connectionName}`,
      service: provider.service,
      connectionName,
      authType: "no_auth",
      configured: true,
      virtual: true,
      default: connectionName === defaultConnectionName,
      profile: this.createNoAuthProfile(provider),
    };
  }

  private async resolveMarketplaceSummary(
    provider: RuntimeProviderDefinition,
    connectionName: string | undefined,
    hasStoredSelection: boolean,
  ): Promise<ConnectionSummary | undefined> {
    const marketplaceId = this.marketplace?.getSnapshot()?.definition.id;
    if (connectionName && connectionName !== (marketplaceId ? `marketplace_${marketplaceId}` : undefined)) {
      return undefined;
    }
    if (!connectionName && (hasStoredSelection || this.supportsAuth(provider, "no_auth"))) return undefined;
    return this.createMarketplaceConnectionSummary(provider, await this.loadProviderPreferences(), !connectionName);
  }

  private createMarketplaceConnectionSummary(
    provider: RuntimeProviderDefinition,
    preferences: ReadonlyMap<string, boolean>,
    isDefault = false,
  ): ConnectionSummary | undefined {
    const snapshot = this.marketplace?.getSnapshot();
    if (!snapshot?.actionsByService.has(provider.service) || preferences.get(provider.service) !== true)
      return undefined;
    return {
      id: `marketplace:${snapshot.definition.id}:${provider.service}`,
      service: provider.service,
      connectionName: `marketplace_${snapshot.definition.id}`,
      authType: "marketplace",
      configured: true,
      virtual: true,
      default: isDefault,
      profile: {
        accountId: `marketplace:${snapshot.definition.id}:${provider.service}`,
        displayName: snapshot.definition.name,
        grantedScopes: [],
      },
      marketplace: { id: snapshot.definition.id, pricing: snapshot.definition.pricing },
    };
  }

  /** Rejects provider setup when none of its catalog actions can execute in this runtime. */
  assertProviderAvailable(service: string): void {
    this.getAvailableProvider(service);
  }

  private getProvider(service: string): RuntimeProviderDefinition {
    const provider = this.catalog.providers.find((provider) => provider.service === service);
    if (!provider) {
      throw new ConnectionError("unknown_service", `Unknown service: ${service}.`);
    }

    return provider;
  }

  private getAvailableProvider(service: string): RuntimeProviderDefinition {
    const provider = this.getProvider(service);
    if (provider.actions.length > 0 && provider.execution.locallyExecutableActionCount === 0) {
      throw new ConnectionError("provider_unavailable", `${provider.displayName} is not available in this runtime.`);
    }

    return provider;
  }

  private supportsAuth(provider: RuntimeProviderDefinition, authType: AuthType): boolean {
    return provider.authTypes.includes(authType);
  }

  private getApiKeyDefinition(provider: RuntimeProviderDefinition): ApiKeyAuthDefinition {
    const auth = provider.auth.find((auth) => auth.type === "api_key");
    if (!auth || auth.type !== "api_key") {
      throw new ConnectionError("unsupported_auth_type", `${provider.service} does not support api_key.`);
    }

    return auth;
  }

  private getCustomCredentialDefinition(provider: RuntimeProviderDefinition): CustomCredentialAuthDefinition {
    const auth = provider.auth.find((auth) => auth.type === "custom_credential");
    if (!auth || auth.type !== "custom_credential") {
      throw new ConnectionError("unsupported_auth_type", `${provider.service} does not support custom_credential.`);
    }

    return auth;
  }

  private async validateApiKeyCredential(
    service: string,
    input: ApiKeyCredentialValidationInput,
    signal?: AbortSignal,
  ): Promise<CredentialValidationResult> {
    this.assertNotCancelled(signal);
    const validators = await this.providerLoader.loadCredentialValidators(service);
    return this.runCredentialValidator(
      service,
      () => validators?.apiKey?.(input, this.createValidatorOptions(signal)),
      signal,
    );
  }

  private async validateCustomCredential(
    service: string,
    input: CustomCredentialValidationInput,
    signal?: AbortSignal,
  ): Promise<CredentialValidationResult> {
    this.assertNotCancelled(signal);
    const validators = await this.providerLoader.loadCredentialValidators(service);
    return this.runCredentialValidator(
      service,
      () => validators?.customCredential?.(input, this.createValidatorOptions(signal)),
      signal,
    );
  }

  private async validateOAuthCredential(
    service: string,
    credential: OAuthCredential,
    signal?: AbortSignal,
  ): Promise<CredentialValidationResult> {
    this.assertNotCancelled(signal);
    const validators = await this.providerLoader.loadCredentialValidators(service);
    return this.runCredentialValidator(
      service,
      () => validators?.oauth2?.(credential, this.createValidatorOptions(signal)),
      signal,
    );
  }

  private createValidatorOptions(signal?: AbortSignal): CredentialValidatorOptions {
    return {
      fetcher: providerFetch,
      logger: this.logger,
      signal,
    };
  }

  private async runCredentialValidator(
    service: string,
    validate: CredentialValidatorCall,
    signal?: AbortSignal,
  ): Promise<CredentialValidationResult> {
    this.assertNotCancelled(signal);
    try {
      const result =
        (await withProviderHttpDispatchResult(
          { operation: "credential_validation", service },
          validate,
          this.providerHttpDispatch,
        )) ?? {};
      this.assertNotCancelled(signal);
      return result;
    } catch (error) {
      if (signal?.aborted) {
        throw cancelledConnectionError();
      }
      if (error instanceof ProviderDispatchRequestError) throw error;
      throw new ConnectionError(
        "credential_verification_failed",
        error instanceof Error ? error.message : `${service} credential verification failed.`,
      );
    }
  }

  private assertNotCancelled(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw cancelledConnectionError();
    }
  }

  private buildCredentialRuntimeData(
    provider: RuntimeProviderDefinition,
    authType: Exclude<AuthType, "no_auth">,
    credentialFields: CredentialDefinition[],
    credentialValues: Record<string, string>,
    validation: CredentialValidationResult,
  ): CredentialRuntimeData {
    return {
      profile: this.createCredentialProfile(provider, authType, credentialFields, credentialValues, validation),
      metadata: {
        ...validation.metadata,
        providerAccountVerified: Boolean(
          validation.profile?.accountId ??
          readLegacyString(validation.metadata, "providerAccountId") ??
          readLegacyString(validation.metadata, "accountId"),
        ),
      },
    };
  }

  private mergeCredentialRuntimeData(
    provider: RuntimeProviderDefinition,
    authType: Exclude<AuthType, "no_auth">,
    credential: OAuthCredential,
    validation: CredentialValidationResult,
  ): CredentialRuntimeData {
    return {
      profile: this.createCredentialProfile(provider, authType, [], {}, validation, {
        profile: credential.profile,
        metadata: credential.metadata,
      }),
      metadata: {
        ...credential.metadata,
        ...(validation.metadata ?? {}),
        // Provider validation cannot replace or invent completed consent provenance.
        oauthAuthorizationId: credential.metadata.oauthAuthorizationId,
        providerAccountVerified:
          Boolean(
            validation.profile?.accountId ??
            readLegacyString(validation.metadata, "providerAccountId") ??
            readLegacyString(validation.metadata, "accountId"),
          ) || credential.metadata.providerAccountVerified === true,
      },
    };
  }

  private createCredentialProfile(
    provider: RuntimeProviderDefinition,
    authType: Exclude<AuthType, "no_auth">,
    credentialFields: CredentialDefinition[],
    credentialValues: Record<string, string>,
    validation: CredentialValidationResult,
    previous?: PreviousCredentialRuntimeData,
  ): CredentialProfile {
    const accountId =
      validation.profile?.accountId ??
      readLegacyString(validation.metadata, "providerAccountId") ??
      readLegacyString(validation.metadata, "accountId") ??
      previous?.profile.accountId ??
      this.createDefaultAccountId(provider, authType, credentialFields, credentialValues);
    const displayName =
      validation.profile?.displayName ??
      readLegacyString(validation.metadata, "accountLabel") ??
      readLegacyString(validation.metadata, "displayName") ??
      previous?.profile.displayName ??
      this.createDefaultDisplayName(provider, authType);

    const grantedScopes =
      validation.profile?.grantedScopes ??
      validation.grantedScopes ??
      readOAuthScopes(validation.metadata?.scope) ??
      readOAuthScopes(previous?.metadata.scope) ??
      previous?.profile.grantedScopes;

    return {
      accountId,
      displayName,
      grantedScopes: normalizeGrantedScopes(grantedScopes),
    };
  }

  private createNoAuthProfile(provider: RuntimeProviderDefinition): CredentialProfile {
    return {
      accountId: `${provider.service}:public`,
      displayName: `${provider.displayName} Public`,
      grantedScopes: [],
    };
  }

  private createDefaultAccountId(
    provider: RuntimeProviderDefinition,
    authType: Exclude<AuthType, "no_auth">,
    credentialFields: CredentialDefinition[],
    credentialValues: Record<string, string>,
  ): string {
    const publicFields = new Set(credentialFields.filter((field) => !field.secret).map((field) => field.key));
    const visibleValues = Object.entries(credentialValues)
      .filter(([key]) => publicFields.has(key))
      .map(([key, value]) => `${key}:${value}`);
    return visibleValues.length > 0
      ? `${provider.service}:${visibleValues.join(":")}`
      : `${provider.service}:${authType}`;
  }

  private createDefaultDisplayName(
    provider: RuntimeProviderDefinition,
    authType: Exclude<AuthType, "no_auth">,
  ): string {
    return `${provider.displayName} ${authType === "api_key" ? "API Key" : "Credential"}`;
  }
}

export function normalizeConnectionName(value: string | undefined): string {
  const name = value?.trim() || defaultConnectionName;
  if (!connectionNamePattern.test(name)) {
    throw new ConnectionError(
      "invalid_connection_name",
      "connectionName must start with a letter or digit, contain only letters, digits, underscores, or hyphens, and be at most 64 characters.",
    );
  }

  return name;
}

function normalizeGrantedScopes(value: string[] | undefined): string[] {
  return [...new Set((value ?? []).map((scope) => scope.trim()).filter(Boolean))];
}

function readLegacyString(metadata: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cancelledConnectionError(): ConnectionError {
  return new ConnectionError("connection_cancelled", "Credential validation was cancelled.");
}
