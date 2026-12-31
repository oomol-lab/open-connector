import type { CatalogStore } from "../catalog-store.ts";
import type { OAuth2AuthDefinition, OAuthClientConfigFieldDefinition } from "../core/types.ts";
import type { EnvironmentOAuthClient } from "./oauth-client-config-environment.ts";

import { optionalRecord, optionalString, optionalStringArray } from "../core/cast.ts";
import { normalizeCredentialValues } from "../core/credential-fields.ts";
import { oauthClientFields } from "../core/provider-setup.ts";
import { assertPublicHttpUrl } from "../core/request.ts";

/**
 * OAuth client configuration supplied by an open-source runtime user.
 */
export type OAuthClientConfig = {
  clientRef?: string;
  service: string;
  clientId: string;
  clientSecret: string;
  /** Non-empty provider-declared scope subset to request. Omit to use every provider default. */
  requestedScopes?: string[];
  /**
   * Absolute redirect URI registered with the provider in place of the runtime's
   * `<origin>/oauth/callback`; any scheme (a custom app scheme, RFC 8252 §7.1).
   * Omit to use the runtime callback.
   */
  redirectUri?: string;
  extra: Record<string, string>;
  secretExtra: Record<string, string>;
};

export interface OAuthClientSnapshot extends OAuthClientConfig {
  /** Resolve the primary client secret for this client id when using the snapshot. */
  useDeploymentSecret?: true;
}

export interface OAuthClientConfigInput {
  clientId: string;
  clientSecret?: string;
  /** Non-empty provider-declared scope subset to request. Omit to use every provider default. */
  requestedScopes?: string[];
  /** Absolute redirect URI override, any scheme. Omit to use the runtime callback. */
  redirectUri?: string;
  extra?: Record<string, unknown>;
  secretExtra?: Record<string, unknown>;
}

interface SaveOAuthClientConfigInput extends OAuthClientConfigInput {
  service: string;
  clientName?: string;
  clientRef?: string;
}

/**
 * Where the application OAuth client of a service comes from: deployment environment variables, or the
 * config stored through the admin API.
 */
export type OAuthClientConfigSource = "environment" | "stored";

/**
 * OAuth client config summary safe to return to the local console.
 */
export interface OAuthClientConfigSummary {
  clientRef?: string;
  clientOptions?: { id: string; name: string; clientId: string; services: string[]; expectedRedirectUri: string }[];
  service: string;
  configured: boolean;
  customClientAvailable: boolean;
  clientId: string | null;
  /** Redirect URI the provider must send the browser to: the configured override, else the runtime callback. */
  expectedRedirectUri: string;
  /** Configured redirect URI override, or null when the runtime callback is used. */
  redirectUri: string | null;
  /** Required client inputs absent from the stored configuration; never contains values. */
  missingFields: string[];
  auth: OAuth2AuthDefinition;
  requestedScopes: string[] | null;
  effectiveScopes: string[];
  extra: Record<string, string>;
  /** Source of the effective client, or null when none is configured. */
  configSource: OAuthClientConfigSource | null;
}

export interface ProviderClient {
  id: string;
  name: string;
  family: "google";
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
  revision: string;
}
export interface ProviderClientStore {
  list(id?: string): Promise<ProviderClient[]>;
  bind(config: OAuthClientConfig, client: ProviderClient, source?: OAuthClientConfig): Promise<void>;
  delete(id: string): Promise<void>;
}

export function credentialClientRef(credential: {
  authType: string;
  metadata?: Record<string, unknown>;
}): string | null {
  if (credential.authType !== "oauth2") return null;
  const ref = optionalString(optionalRecord(credential.metadata?.oauthClientConfig)?.clientRef);
  return ref && !ref.startsWith("env:") ? ref : null;
}

interface OAuthClientConfigServiceOptions {
  clients?: ProviderClientStore;
  catalog: CatalogStore;
  origin: string;
  store: IOAuthClientConfigStore;
  isCustomClientConfigAvailable?: (service: string) => boolean;
  /**
   * Application clients set by the deployment environment. Each one takes precedence over a stored
   * config for its service, and the admin API refuses to change or delete that service's config.
   */
  environmentClients?: readonly EnvironmentOAuthClient[];
}

/**
 * Storage contract for local OAuth client configs.
 */
export interface IOAuthClientConfigStore {
  get(service: string): Promise<OAuthClientConfig | undefined>;
  set(config: OAuthClientConfig): Promise<void>;
  delete(service: string): Promise<void>;
  list(excludedServices?: ReadonlySet<string>): Promise<OAuthClientConfig[]>;
}

/**
 * Manages user-provided OAuth app client configuration.
 *
 * The open-source runtime intentionally requires users to bring their own
 * OAuth app. Managed OAuth clients are intentionally outside this local runtime.
 */
export class OAuthClientConfigService {
  private static readonly callbackPath = "/oauth/callback";

  private readonly clients?: ProviderClientStore;
  private readonly catalog: CatalogStore;
  private readonly origin: string;
  private readonly store: IOAuthClientConfigStore;
  private readonly isCustomClientConfigAvailable: (service: string) => boolean;
  private readonly environmentClients = new Map<
    string,
    { client: EnvironmentOAuthClient; config: OAuthClientConfig }
  >();

  /**
   * Throws, naming the variable, when an environment client fails the validation an admin API write of the same
   * values would fail.
   */
  constructor(input: OAuthClientConfigServiceOptions) {
    this.clients = input.clients;
    this.catalog = input.catalog;
    this.origin = input.origin.replace(/\/$/, "");
    this.store = input.store;
    this.isCustomClientConfigAvailable = input.isCustomClientConfigAvailable ?? (() => false);
    for (const client of input.environmentClients ?? []) {
      this.environmentClients.set(client.service, { client, config: this.normalizeEnvironmentClient(client) });
    }
  }

  private supportsReuse(service: string): boolean {
    return (
      ["gmail", "googledrive", "googlesheets"].includes(service) &&
      this.getOAuthDefinition(service).clientFamily === "google"
    );
  }

  private deploymentRef(service: string): string | undefined {
    return this.environmentClients.has(service) && this.supportsReuse(service) ? "env:" + service : undefined;
  }

  async resolveReference(
    config: OAuthClientConfig,
    clients?: ProviderClient[],
  ): Promise<OAuthClientConfig | undefined> {
    const ref = config.clientRef;
    if (!ref) return config;
    if (!this.supportsReuse(config.service)) return undefined;
    let client: ProviderClient | OAuthClientConfig | undefined;
    if (ref.startsWith("env:")) {
      const source = ref.slice(4);
      if (this.supportsReuse(source)) client = this.environmentClients.get(source)?.config;
    } else {
      client = (clients ?? (await this.clients?.list(ref)))?.find((c) => c.id === ref && c.family === "google");
    }
    if (!client || client.clientId !== config.clientId) return undefined;
    return { ...config, clientSecret: client.clientSecret, redirectUri: client.redirectUri };
  }

  async listConfigs(): Promise<OAuthClientConfigSummary[]> {
    const configured = new Map(
      (await this.store.list(new Set(this.environmentClients.keys()))).map((config) => [config.service, config]),
    );
    const clients = (await this.clients?.list()) ?? [];
    const options = clients.map(({ id, name, clientId, redirectUri }) => ({
      id,
      name,
      clientId,
      redirectUri,
      services: [] as string[],
    }));
    const refs = new Map<string, string>();
    const providers = this.listOAuthProviders();
    for (const { service, auth } of providers) {
      if (!this.clients || auth.clientFamily !== "google" || !this.supportsReuse(service)) continue;
      const stored = configured.get(service);
      const config = this.environmentClients.get(service)?.config ?? stored;
      if (!config) continue;
      const ref = this.deploymentRef(service) ?? config.clientRef ?? "legacy:" + service;
      refs.set(service, ref);
      if (!config.clientRef)
        options.push({
          id: ref,
          name: service,
          clientId: config.clientId,
          redirectUri: config.redirectUri,
          services: [],
        });
      const option = options.find((item) => item.id === ref && item.clientId === config.clientId);
      option?.services.push(service);
      if (stored?.clientRef) {
        const resolved = await this.resolveReference(stored, clients);
        if (resolved) configured.set(service, resolved);
        else configured.delete(service);
      }
    }
    return providers
      .map(({ service, auth }) => {
        const summary = this.toSummary(service, auth, this.resolveConfig(service, configured.get(service)));
        if (!this.clients || auth.clientFamily !== "google" || !this.supportsReuse(service)) return summary;
        return {
          ...summary,
          clientRef: summary.configured ? refs.get(service) : undefined,
          clientOptions: options.map(({ redirectUri, ...option }) => ({
            ...option,
            expectedRedirectUri: this.expectedRedirectUri(service, { redirectUri }),
          })),
        };
      })
      .sort((left, right) => Number(right.configured) - Number(left.configured));
  }

  async deleteClient(id: string): Promise<{ id: string }> {
    if (!this.clients || id.includes(":"))
      throw new OAuthClientConfigError("invalid_input", "Select a saved OAuth client.");
    await this.clients.delete(id);
    return { id };
  }

  async getSummary(service: string): Promise<OAuthClientConfigSummary> {
    const auth = this.getOAuthDefinition(service);
    return this.toSummary(service, auth, await this.readConfig(service));
  }

  async getConfig(service: string): Promise<OAuthClientConfig | undefined> {
    this.getOAuthDefinition(service);
    return (await this.readConfig(service)).config;
  }

  snapshotReferencedClient(config: OAuthClientConfig): OAuthClientSnapshot | undefined {
    if (config.clientRef)
      return {
        ...config,
        clientSecret: "",
        useDeploymentSecret: config.clientRef.startsWith("env:") ? true : undefined,
      };
    if (!this.environmentClients.has(config.service)) return undefined;
    return { ...config, clientSecret: "", useDeploymentSecret: true };
  }

  async upsertConfig(input: SaveOAuthClientConfigInput): Promise<OAuthClientConfigSummary> {
    this.assertNotFromEnvironment(input.service);
    const previous = await this.getConfig(input.service);
    const sameClient = previous?.clientId === input.clientId.trim();
    if (input.clientRef !== undefined || input.clientName !== undefined || (sameClient && previous?.clientRef)) {
      return this.saveReusableClient(input, previous);
    }
    const secretExtra: Record<string, unknown> = sameClient ? { ...previous?.secretExtra } : {};
    for (const field of filterClientConfigFields(
      this.getOAuthDefinition(input.service).clientConfigFields,
      "secretExtra",
    )) {
      if (input.extra && field.key in input.extra) secretExtra[field.key] = input.extra[field.key];
    }
    Object.assign(secretExtra, input.secretExtra);
    const config = this.normalizeConfig(input.service, {
      ...input,
      clientSecret: input.clientSecret ?? (sameClient ? previous?.clientSecret : undefined),
      secretExtra,
    });
    await this.store.set(config);
    return this.toSummary(input.service, this.getOAuthDefinition(input.service), { config, source: "stored" });
  }

  private async saveReusableClient(
    input: SaveOAuthClientConfigInput,
    previous?: OAuthClientConfig,
  ): Promise<OAuthClientConfigSummary> {
    const sameClient = previous?.clientId === input.clientId.trim();
    if (!this.clients || !this.supportsReuse(input.service))
      throw new OAuthClientConfigError("invalid_input", "This provider cannot reuse a client.");
    const ref = input.clientRef ?? (input.clientName === undefined ? previous?.clientRef : undefined);
    const invalid = () =>
      new OAuthClientConfigError("invalid_input", "Select a compatible Google client or create a new one.");
    if (
      (input.clientRef !== undefined && input.clientName !== undefined) ||
      ref === "" ||
      Object.keys(input.extra ?? {}).length ||
      Object.keys(input.secretExtra ?? {}).length
    )
      throw invalid();
    const name = input.clientName?.trim();
    if (!ref && (!name || name.length > 80)) throw invalid();
    const service = input.service;
    const clientId = input.clientId.trim();
    let source: OAuthClientConfig | undefined;
    let client: ProviderClient | undefined;
    const requestedScopes = normalizeRequestedScopes(input.requestedScopes);
    if (ref?.startsWith("env:")) {
      if (input.clientSecret !== undefined || input.redirectUri !== undefined) throw invalid();
      const config: OAuthClientConfig = {
        service,
        clientId,
        clientSecret: "",
        clientRef: ref,
        extra: {},
        secretExtra: {},
        requestedScopes,
      };
      if (!(await this.resolveReference(config))) throw invalid();
      await this.store.set(config);
      return this.getSummary(service);
    }
    if (ref && !ref.startsWith("legacy:")) {
      [client] = await this.clients.list(ref);
      if (
        !client ||
        client.family !== "google" ||
        client.clientId !== clientId ||
        (input.clientSecret !== undefined && previous?.clientRef !== ref) ||
        (input.redirectUri !== undefined && normalizeRedirectUri(input.redirectUri) !== client.redirectUri)
      )
        throw invalid();
    } else {
      if (ref) {
        const from = ref.slice(7);
        if (
          !this.supportsReuse(from) ||
          this.environmentClients.has(from) ||
          input.clientSecret !== undefined ||
          input.redirectUri !== undefined
        )
          throw invalid();
        source = await this.store.get(from);
        if (!source || source.clientRef || source.clientId !== clientId || !source.clientSecret) throw invalid();
      }
      const base =
        source ??
        this.normalizeConfig(service, {
          ...input,
          clientSecret: input.clientSecret ?? (sameClient && !previous?.clientRef ? previous?.clientSecret : undefined),
          redirectUri: input.redirectUri ?? (sameClient ? previous?.redirectUri : undefined),
        });
      client = {
        id: crypto.randomUUID(),
        revision: "",
        family: "google",
        name: name ?? base.service,
        clientId,
        clientSecret: base.clientSecret,
        redirectUri: base.redirectUri,
      };
    }
    if (input.clientSecret !== undefined && !input.clientSecret.trim()) throw invalid();
    await this.clients.bind(
      {
        service,
        clientId,
        clientSecret: input.clientSecret?.trim() ?? "",
        extra: {},
        secretExtra: {},
        requestedScopes,
      },
      client,
      source,
    );
    return this.getSummary(service);
  }

  normalizeConfig(
    service: string,
    input: OAuthClientConfigInput,
    auth: OAuth2AuthDefinition = this.getOAuthDefinition(service),
  ): OAuthClientConfig {
    const clientId = input.clientId.trim();
    const clientSecret = (input.clientSecret ?? "").trim();
    if (!clientId) {
      throw new OAuthClientConfigError("invalid_input", "clientId is required.");
    }
    if (!clientSecret && auth.tokenEndpointAuthMethod !== "none") {
      throw new OAuthClientConfigError("invalid_input", "clientSecret is required.");
    }

    const submittedExtra = input.extra ?? {};
    const config: OAuthClientConfig = {
      service,
      clientId,
      clientSecret,
      requestedScopes: normalizeRequestedScopes(input.requestedScopes),
      redirectUri: normalizeRedirectUri(input.redirectUri),
      extra: normalizeCredentialValues({
        fields: filterClientConfigFields(auth.clientConfigFields, "extra"),
        values: pickClientConfigFieldValues(auth.clientConfigFields, submittedExtra, "extra"),
        createError: (message) => new OAuthClientConfigError("invalid_input", message),
      }),
      secretExtra: normalizeCredentialValues({
        fields: filterClientConfigFields(auth.clientConfigFields, "secretExtra"),
        values: {
          ...pickClientConfigFieldValues(auth.clientConfigFields, submittedExtra, "secretExtra"),
          ...(input.secretExtra ?? {}),
        },
        createError: (message) => new OAuthClientConfigError("invalid_input", message),
      }),
    };
    assertNoUnexpectedClientConfigFields(auth.clientConfigFields, submittedExtra, input.secretExtra ?? {});
    return config;
  }

  async deleteConfig(service: string): Promise<{ service: string; configured: false }> {
    this.getOAuthDefinition(service);
    this.assertNotFromEnvironment(service);
    await this.store.delete(service);
    return { service, configured: false };
  }

  /**
   * The redirect URI an authorization request and its code exchange carry: the
   * config's override when it has one, else the runtime's own callback route.
   */
  expectedRedirectUri(service: string, config?: Pick<OAuthClientConfig, "redirectUri">): string {
    this.getOAuthDefinition(service);
    return config?.redirectUri ?? `${this.origin}${OAuthClientConfigService.callbackPath}`;
  }

  resolveEndpointUrl(service: string, endpointUrl: string, config: OAuthClientConfig): string {
    this.getOAuthDefinition(service);
    const resolved = endpointUrl.replaceAll(/\{(\+?)([A-Za-z0-9_]+)\}/g, (_match, rawModifier: string, key: string) => {
      const value = config.extra[key];
      if (!value) {
        throw new OAuthClientConfigError("invalid_input", `${key} is required.`);
      }
      return rawModifier === "+" ? value.replace(/\/+$/, "") : encodeURIComponent(value);
    });
    assertOAuthEndpointUrl(resolved);
    return resolved;
  }

  getOAuthDefinition(service: string): OAuth2AuthDefinition {
    const provider = this.catalog.providers.find((provider) => provider.service === service);
    if (!provider) {
      throw new OAuthClientConfigError("unknown_service", `Unknown service: ${service}.`);
    }

    const auth = provider.auth.find((auth) => auth.type === "oauth2");
    if (!auth || auth.type !== "oauth2") {
      throw new OAuthClientConfigError("unsupported_auth_type", `${service} does not support oauth2.`);
    }

    return auth;
  }

  /** Resolve the scopes an authorization request should send. */
  getEffectiveScopes(service: string, config: OAuthClientConfig): string[] {
    const auth = this.getOAuthDefinition(service);
    return resolveRequestedOAuthScopes(auth, config.requestedScopes);
  }

  /** The environment client of a service, which shadows its stored config, else the stored config. */
  private async readConfig(service: string): Promise<ResolvedOAuthClientConfig> {
    const stored = this.environmentClients.has(service) ? undefined : await this.store.get(service);
    return this.resolveConfig(service, stored?.clientRef ? await this.resolveReference(stored) : stored);
  }

  private resolveConfig(service: string, stored: OAuthClientConfig | undefined): ResolvedOAuthClientConfig {
    const environment = this.environmentClients.get(service)?.config;
    if (environment) {
      const clientRef = this.deploymentRef(service);
      return { config: clientRef ? { ...environment, clientRef } : environment, source: "environment" };
    }
    const config = normalizeStoredOAuthClientConfig(stored);
    return { config, source: config ? "stored" : null };
  }

  /**
   * Validate an environment client exactly as an admin API write of the same values. The redirect URI is
   * checked on its own first so the error can name its variable.
   */
  private normalizeEnvironmentClient(client: EnvironmentOAuthClient): OAuthClientConfig {
    const fail = (variable: string, error: unknown): never => {
      if (!(error instanceof OAuthClientConfigError)) throw error;
      throw new Error(`${variable} cannot configure ${client.service}: ${error.message}`);
    };
    try {
      normalizeRedirectUri(client.redirectUri);
    } catch (error) {
      fail(client.redirectUriVariable, error);
    }
    try {
      return this.normalizeConfig(
        client.service,
        {
          clientId: client.clientId,
          clientSecret: client.clientSecret,
          requestedScopes: client.requestedScopes,
          redirectUri: client.redirectUri,
          extra: client.fields,
        },
        client.auth,
      );
    } catch (error) {
      return fail(`${client.prefix}_*`, error);
    }
  }

  private assertNotFromEnvironment(service: string): void {
    const client = this.environmentClients.get(service)?.client;
    if (!client) return;
    throw new OAuthClientConfigError(
      "oauth_client_config_from_environment",
      `The ${service} OAuth client is set by ${client.clientIdVariable} and the other ${client.prefix}_ variables; change those variables instead.`,
    );
  }

  private listOAuthProviders(): Array<{ service: string; auth: OAuth2AuthDefinition }> {
    return this.catalog.providers.flatMap((provider) => {
      const auth = provider.auth.find((auth) => auth.type === "oauth2");
      return auth && auth.type === "oauth2" ? [{ service: provider.service, auth }] : [];
    });
  }

  private toSummary(
    service: string,
    auth: OAuth2AuthDefinition,
    { config, source }: ResolvedOAuthClientConfig,
  ): OAuthClientConfigSummary {
    return {
      service,
      configured: config != null,
      customClientAvailable: this.isCustomClientConfigAvailable(service),
      clientId: config?.clientId ?? null,
      expectedRedirectUri: this.expectedRedirectUri(service, config),
      redirectUri: config?.redirectUri ?? null,
      missingFields: oauthClientFields(auth)
        .filter((field) => {
          if (!field.required) return false;
          const value = field.location
            ? (config?.[field.location][field.key] ?? field.defaultValue)
            : field.key === "clientId"
              ? config?.clientId
              : config?.clientSecret;
          return !value?.trim();
        })
        .map((field) => field.key),
      auth,
      requestedScopes: config?.requestedScopes ?? null,
      effectiveScopes: resolveRequestedOAuthScopes(auth, config?.requestedScopes),
      // An environment client never lists a secret field; a stored config lists `extra` as it always has.
      extra:
        source === "environment"
          ? omitSecretClientConfigFields(auth.clientConfigFields, config?.extra ?? {})
          : (config?.extra ?? {}),
      configSource: source,
    };
  }
}

interface ResolvedOAuthClientConfig {
  config: OAuthClientConfig | undefined;
  source: OAuthClientConfigSource | null;
}

/** Keep consent-time settings while resolving the current secret for a deployment-managed client. */
export async function resolveOAuthClientSnapshot(
  configs: OAuthClientConfigService,
  service: string,
  snapshot?: OAuthClientSnapshot,
): Promise<OAuthClientConfig | undefined> {
  if (snapshot?.clientRef) return configs.resolveReference(snapshot);
  if (snapshot && !snapshot.useDeploymentSecret) return snapshot;
  const current = await configs.getConfig(service);
  if (!snapshot) return current;
  if (current?.clientId !== snapshot.clientId) return undefined;
  return { ...snapshot, clientSecret: current.clientSecret };
}

/** Read a connection-scoped OAuth client config stored in credential metadata. */
export function readOAuthClientConfigMetadata(
  service: string,
  metadata: Record<string, unknown>,
): OAuthClientSnapshot | undefined {
  const value = optionalRecord(metadata.oauthClientConfig);
  const clientId = optionalString(value?.clientId);
  if (!clientId) {
    return undefined;
  }

  return {
    service,
    clientId,
    clientSecret: optionalString(value?.clientSecret) ?? "",
    clientRef: optionalString(value?.clientRef),
    useDeploymentSecret: value?.useDeploymentSecret === true ? true : undefined,
    requestedScopes: optionalStringArray(value?.requestedScopes),
    redirectUri: optionalString(value?.redirectUri),
    extra: readStringRecord(value?.extra),
    secretExtra: readStringRecord(value?.secretExtra),
  };
}

/**
 * Error with a stable code suitable for HTTP responses.
 */
export class OAuthClientConfigError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function filterClientConfigFields(
  fields: OAuthClientConfigFieldDefinition[] | undefined,
  location: "extra" | "secretExtra",
): OAuthClientConfigFieldDefinition[] {
  return (fields ?? []).filter((field) => (field.location ?? "extra") === location);
}

function pickClientConfigFieldValues(
  fields: OAuthClientConfigFieldDefinition[] | undefined,
  values: Record<string, unknown>,
  location: "extra" | "secretExtra",
): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const field of filterClientConfigFields(fields, location)) {
    output[field.key] = values[field.key] ?? field.defaultValue;
  }
  return output;
}

/** Public extra values without any field the provider declares secret, for an environment client's summary. */
function omitSecretClientConfigFields(
  fields: OAuthClientConfigFieldDefinition[] | undefined,
  extra: Record<string, string>,
): Record<string, string> {
  const secret = new Set((fields ?? []).filter((field) => field.secret).map((field) => field.key));
  return Object.fromEntries(Object.entries(extra).filter(([key]) => !secret.has(key)));
}

function assertNoUnexpectedClientConfigFields(
  fields: OAuthClientConfigFieldDefinition[] | undefined,
  extra: Record<string, unknown>,
  secretExtra: Record<string, unknown>,
): void {
  const keys = new Set((fields ?? []).map((field) => field.key));
  for (const key of [...Object.keys(extra), ...Object.keys(secretExtra)]) {
    if (!keys.has(key)) {
      throw new OAuthClientConfigError("invalid_input", `Unexpected credential field: ${key}.`);
    }
  }
}

function normalizeStoredOAuthClientConfig(config: OAuthClientConfig | undefined): OAuthClientConfig | undefined {
  if (!config) {
    return undefined;
  }

  return {
    ...config,
    secretExtra: config.secretExtra ?? {},
  };
}

function normalizeRequestedScopes(requestedScopes: string[] | undefined): string[] | undefined {
  if (requestedScopes === undefined) return undefined;
  if (!Array.isArray(requestedScopes) || requestedScopes.some((scope) => typeof scope !== "string")) {
    throw new OAuthClientConfigError("invalid_input", "requestedScopes must be an array of strings.");
  }
  return [...new Set(requestedScopes.map((scope) => scope.trim()).filter(Boolean))];
}

/**
 * Schemes that can never be a redirection endpoint: they run script, embed a
 * document, or read local resources in the browser that follows the redirect.
 */
const forbiddenRedirectUriSchemes = new Set(["javascript:", "vbscript:", "data:", "file:", "blob:", "about:"]);

/**
 * Validate a redirect URI override. It must be an absolute URL; the scheme is
 * free (a native app registers a custom scheme with the provider, RFC 8252 §7.1)
 * except for schemes that can never be a redirection endpoint, and user info and
 * a fragment are not part of any registered redirect (RFC 6749 §3.1.2). The
 * trimmed input is kept verbatim: the provider compares it byte for byte with
 * the value registered on the OAuth app, so it is never re-serialized. That is
 * why the checks read the raw string: the URL parser drops an empty `#` or `@`
 * and strips tabs and newlines, so the parsed value can differ from the stored
 * one.
 */
function normalizeRedirectUri(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new OAuthClientConfigError("invalid_input", "redirectUri must be a string.");
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new OAuthClientConfigError("invalid_input", "redirectUri must be an absolute URL.");
  }
  // A URI never carries whitespace, control characters, or a backslash (RFC 3986 §2).
  if (/[\s\p{Cc}\\]/u.test(trimmed)) {
    throw new OAuthClientConfigError("invalid_input", "redirectUri must be an absolute URL.");
  }
  if (forbiddenRedirectUriSchemes.has(url.protocol)) {
    throw new OAuthClientConfigError("invalid_input", "redirectUri scheme is not allowed.");
  }
  // The parser lowercases the scheme but keeps its length, so the raw authority
  // starts right after it; an opaque path (no host) may legitimately contain `@`.
  const authority = url.host ? /^\/*([^/?]*)/.exec(trimmed.slice(url.protocol.length))?.[1] : undefined;
  if (trimmed.includes("#") || authority?.includes("@")) {
    throw new OAuthClientConfigError("invalid_input", "redirectUri must not contain user info or a fragment.");
  }
  return trimmed;
}

function readStringRecord(value: unknown): Record<string, string> {
  const record = optionalRecord(value);
  if (!record) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(record).flatMap(([key, item]) => {
      const normalized = optionalString(item);
      return normalized ? [[key, normalized]] : [];
    }),
  );
}

function assertOAuthEndpointUrl(value: string): void {
  const url = assertPublicHttpUrl(value, {
    fieldName: "OAuth endpoint URL",
    createError: (message) => new OAuthClientConfigError("invalid_input", message),
  });
  if (url.protocol !== "https:") {
    throw new OAuthClientConfigError("invalid_input", "OAuth endpoint URL must use https.");
  }
}

/** Add connection prerequisites without rejecting unknown or reduced requested scopes. */
export function resolveRequestedOAuthScopes(auth: OAuth2AuthDefinition, scopes?: string[]): string[] {
  if (auth.authorizationRequestFields?.scope === false) return [];
  return [...new Set([...(normalizeRequestedScopes(scopes) ?? auth.scopes), ...(auth.requiredScopes ?? [])])];
}
