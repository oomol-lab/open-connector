import type { ProviderFetch } from "../providers/provider-runtime.ts";
import type { IVaultStore } from "../server/storage/vault-store.ts";
import type {
  DopplerUpstreamConfig,
  InfisicalUpstreamConfig,
  ScopedVaultAccess,
  StoredVaultUpstreamRecord,
  VaultCallerContext,
  VaultKeyMetadata,
  VaultKeySource,
  VaultScope,
  VaultSecretValue,
  VaultStatus,
  VaultUpstreamConfig,
  VaultUpstreamConfigInput,
  VaultUpstreamConfigSummary,
} from "./vault-types.ts";

import { ExecutionError } from "../core/execution-error.ts";
import { buildSecretAad, buildUpstreamAad, VaultCrypto } from "./vault-crypto.ts";
import {
  computeSecretHint,
  isValidVaultKeyName,
  isVaultScope,
  isVaultUpstreamProvider,
  matchesVaultFolder,
  parseVaultFolder,
  VAULT_SCOPES,
} from "./vault-types.ts";
import {
  DEFAULT_DOPPLER_BASE_URL,
  DEFAULT_INFISICAL_BASE_URL,
  getUpstreamSecret,
  listUpstreamKeys,
  normalizeUpstreamBaseUrl,
} from "./vault-upstream.ts";

export interface VaultServiceOptions {
  store: IVaultStore;
  crypto?: VaultCrypto;
  keySource?: VaultKeySource;
  fetcher?: ProviderFetch;
}

export interface PutVaultSecretInput {
  scope: string;
  name: string;
  value: string;
  folder?: string;
  description?: string;
}

export interface MoveVaultSecretInput {
  scope: string;
  name: string;
  folder: string;
  description?: string;
  hasDescription?: boolean;
}

/**
 * Core Cloudflare-hosted Vault service with strict `personal` vs `work` isolation,
 * AES-256-GCM AAD-bound local storage, and optional per-scope Infisical / Doppler Cloud adapters.
 */
export class VaultService {
  private readonly store: IVaultStore;
  private readonly crypto?: VaultCrypto;
  private readonly keySource: VaultKeySource;
  private readonly fetcher?: ProviderFetch;

  constructor(options: VaultServiceOptions) {
    this.store = options.store;
    this.crypto = options.crypto;
    this.keySource = options.keySource ?? (options.crypto ? "vault_master_key" : "none");
    this.fetcher = options.fetcher;
  }

  getStatus(): VaultStatus {
    return {
      encryptionConfigured: Boolean(this.crypto),
      keySource: this.keySource,
      scopes: VAULT_SCOPES,
    };
  }

  /**
   * Bind the Vault to a single HTTP/MCP caller's identity so `vault.list_keys` and `vault.get_secret`
   * can never read or list across `personal` / `work` boundaries.
   */
  bindToCaller(caller: VaultCallerContext): ScopedVaultAccess {
    const allowedScopes = resolveAllowedScopes(caller);
    return {
      listKeys: (requestedScope, signal, folder) =>
        this.listKeysForCaller(allowedScopes, requestedScope, signal, folder),
      getSecret: (name, requestedScope, signal) => this.getSecretForCaller(allowedScopes, name, requestedScope, signal),
    };
  }

  /** Admin listing: returns metadata only (never plaintext). */
  async listAdminKeys(scope?: VaultScope, folderInput?: string): Promise<VaultKeyMetadata[]> {
    const folderFilter = requireFolder(folderInput);
    const records = await this.store.listSecrets(scope);
    return records
      .filter((record) => matchesVaultFolder(record.folder, folderFilter))
      .map((record) => ({
        name: record.name,
        scope: record.scope,
        folder: record.folder,
        provider: "cloudflare_vault",
        updated_at: record.updatedAt,
        hint: record.hint,
        description: record.description,
      }));
  }

  /** Admin create or rotate one encrypted secret in the built-in Cloudflare Vault. */
  async putSecret(input: PutVaultSecretInput): Promise<VaultKeyMetadata> {
    const crypto = this.requireCrypto();
    const scope = requireScope(input.scope);
    const name = requireKeyName(input.name);
    if (typeof input.value !== "string" || input.value.length === 0) {
      throw new ExecutionError("invalid_input", "Secret value must be a non-empty string.", "invalid_input");
    }
    const existing = await this.store.getSecret(scope, name);
    const folder = input.folder !== undefined ? requireFolder(input.folder) : (existing?.folder ?? "");
    const description =
      input.description !== undefined ? normalizeOptionalText(input.description, 256) : existing?.description;
    const now = new Date().toISOString();
    const ciphertext = await crypto.encrypt(input.value, buildSecretAad(scope, name));
    const hint = computeSecretHint(input.value);
    await this.store.upsertSecret({
      scope,
      name,
      folder,
      ciphertext,
      hint,
      description,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    return {
      name,
      scope,
      folder,
      provider: "cloudflare_vault",
      updated_at: now,
      hint,
      description,
    };
  }

  /** Admin move a secret to a different folder (and/or edit description) without touching ciphertext or AAD. */
  async moveSecret(input: MoveVaultSecretInput): Promise<VaultKeyMetadata> {
    const scope = requireScope(input.scope);
    const name = requireKeyName(input.name);
    const folder = requireFolder(input.folder);
    const description = input.hasDescription ? normalizeOptionalText(input.description, 256) : undefined;
    const updated = await this.store.updateSecretMetadata(scope, name, {
      folder,
      description,
      hasDescription: input.hasDescription,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) {
      throw new ExecutionError(
        "vault_secret_not_found",
        `Secret '${name}' was not found in scope '${scope}'.`,
        "not_found",
      );
    }
    return {
      name: updated.name,
      scope: updated.scope,
      folder: updated.folder,
      provider: "cloudflare_vault",
      updated_at: updated.updatedAt,
      hint: updated.hint,
      description: updated.description,
    };
  }

  /** Admin delete one built-in secret. */
  async deleteSecret(scopeInput: string, nameInput: string): Promise<boolean> {
    const scope = requireScope(scopeInput);
    const name = requireKeyName(nameInput);
    return this.store.deleteSecret(scope, name);
  }

  /** Admin listing of configured external upstream adapters (never returns tokens). */
  async listUpstreamConfigs(): Promise<VaultUpstreamConfigSummary[]> {
    const records = await this.store.listUpstreamConfigs();
    if (records.length === 0) {
      return [];
    }
    const crypto = this.requireCrypto();
    const summaries: VaultUpstreamConfigSummary[] = [];
    for (const record of records) {
      const config = await this.decryptUpstreamRecord(crypto, record);
      summaries.push(summarizeUpstreamConfig(record, config));
    }
    return summaries;
  }

  /** Admin create or update an Infisical / Doppler upstream adapter for one scope. */
  async putUpstreamConfig(input: VaultUpstreamConfigInput): Promise<VaultUpstreamConfigSummary> {
    const crypto = this.requireCrypto();
    const scope = requireScope(input.scope);
    if (!isVaultUpstreamProvider(input.provider)) {
      throw new ExecutionError("invalid_input", "Upstream provider must be 'infisical' or 'doppler'.", "invalid_input");
    }

    const existingRecord = await this.store.getUpstreamConfig(scope);
    const existingConfig =
      existingRecord && existingRecord.provider === input.provider
        ? await this.decryptUpstreamRecord(crypto, existingRecord)
        : undefined;

    const serviceToken = input.serviceToken?.trim() || existingConfig?.serviceToken;
    if (!serviceToken) {
      throw new ExecutionError("invalid_input", "serviceToken is required.", "invalid_input");
    }

    let config: VaultUpstreamConfig;
    if (input.provider === "infisical") {
      const workspaceId = input.workspaceId?.trim();
      const environment = input.environment?.trim();
      if (!workspaceId) {
        throw new ExecutionError("invalid_input", "workspaceId is required for Infisical.", "invalid_input");
      }
      if (!environment) {
        throw new ExecutionError("invalid_input", "environment is required for Infisical.", "invalid_input");
      }
      const secretPath = input.secretPath?.trim() || "/";
      if (!secretPath.startsWith("/")) {
        throw new ExecutionError("invalid_input", "secretPath must start with '/'.", "invalid_input");
      }
      const infisicalConfig: InfisicalUpstreamConfig = {
        provider: "infisical",
        serviceToken,
        workspaceId,
        environment,
        secretPath,
        baseUrl: normalizeUpstreamBaseUrl(input.baseUrl, DEFAULT_INFISICAL_BASE_URL),
      };
      config = infisicalConfig;
    } else {
      const dopplerConfig: DopplerUpstreamConfig = {
        provider: "doppler",
        serviceToken,
        project: input.project?.trim() || undefined,
        config: input.config?.trim() || undefined,
        baseUrl: normalizeUpstreamBaseUrl(input.baseUrl, DEFAULT_DOPPLER_BASE_URL),
      };
      config = dopplerConfig;
    }

    const now = new Date().toISOString();
    const label = normalizeOptionalText(input.label, 128);
    const configCiphertext = await crypto.encrypt(JSON.stringify(config), buildUpstreamAad(scope, config.provider));
    const stored: StoredVaultUpstreamRecord = {
      scope,
      provider: config.provider,
      configCiphertext,
      label,
      createdAt: existingRecord?.createdAt ?? now,
      updatedAt: now,
    };
    await this.store.upsertUpstreamConfig(stored);
    return summarizeUpstreamConfig(stored, config);
  }

  /** Admin delete an external upstream adapter for one scope (reverts scope to built-in Vault only). */
  async deleteUpstreamConfig(scopeInput: string): Promise<boolean> {
    const scope = requireScope(scopeInput);
    return this.store.deleteUpstreamConfig(scope);
  }

  /** Admin connectivity check for an upstream adapter: verifies listKeys works without returning secret values. */
  async testUpstreamConfig(
    scopeInput: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; scope: VaultScope; provider: VaultUpstreamConfig["provider"]; keyCount: number }> {
    const scope = requireScope(scopeInput);
    const crypto = this.requireCrypto();
    const record = await this.store.getUpstreamConfig(scope);
    if (!record) {
      throw new ExecutionError(
        "vault_upstream_not_found",
        `No upstream vault adapter is configured for scope '${scope}'.`,
        "not_found",
      );
    }
    const config = await this.decryptUpstreamRecord(crypto, record);
    const keys = await listUpstreamKeys(scope, config, record.updatedAt, { fetcher: this.fetcher, signal });
    return {
      ok: true,
      scope,
      provider: config.provider,
      keyCount: keys.length,
    };
  }

  private async listKeysForCaller(
    allowedScopes: readonly VaultScope[],
    requestedScope?: string,
    signal?: AbortSignal,
    folderInput?: string,
  ): Promise<{ scope?: VaultScope; keys: VaultKeyMetadata[] }> {
    if (allowedScopes.length === 0) {
      throw new ExecutionError(
        "vault_scope_forbidden",
        "Vault access requires a runtime token bound to the 'personal' or 'work' scope.",
        "forbidden",
      );
    }

    const folderFilter = requireFolder(folderInput);

    let scopesToQuery: readonly VaultScope[];
    let resolvedScope: VaultScope | undefined;
    if (requestedScope !== undefined) {
      const normalized = requireScope(requestedScope);
      if (!allowedScopes.includes(normalized)) {
        throw new ExecutionError(
          "vault_scope_forbidden",
          `Caller is not authorized to access vault scope '${normalized}'.`,
          "forbidden",
        );
      }
      scopesToQuery = [normalized];
      resolvedScope = normalized;
    } else if (allowedScopes.length === 1) {
      scopesToQuery = allowedScopes;
      resolvedScope = allowedScopes[0];
    } else {
      scopesToQuery = allowedScopes;
      resolvedScope = undefined;
    }

    const keys: VaultKeyMetadata[] = [];
    for (const scope of scopesToQuery) {
      const byName = new Map<string, VaultKeyMetadata>();
      const localRecords = await this.store.listSecrets(scope);
      for (const record of localRecords) {
        byName.set(record.name, {
          name: record.name,
          scope: record.scope,
          folder: record.folder,
          provider: "cloudflare_vault",
          updated_at: record.updatedAt,
          hint: record.hint,
          description: record.description,
        });
      }

      const upstreamRecord = await this.store.getUpstreamConfig(scope);
      if (upstreamRecord) {
        const crypto = this.requireCrypto();
        const upstreamConfig = await this.decryptUpstreamRecord(crypto, upstreamRecord);
        const upstreamKeys = await listUpstreamKeys(scope, upstreamConfig, upstreamRecord.updatedAt, {
          fetcher: this.fetcher,
          signal,
        });
        for (const item of upstreamKeys) {
          byName.set(item.name, item);
        }
      }

      const scopeItems = [...byName.values()]
        .filter((item) => matchesVaultFolder(item.folder, folderFilter))
        .sort((a, b) => a.name.localeCompare(b.name));
      keys.push(...scopeItems);
    }

    return resolvedScope ? { scope: resolvedScope, keys } : { keys };
  }

  private async getSecretForCaller(
    allowedScopes: readonly VaultScope[],
    nameInput: string,
    requestedScope?: string,
    signal?: AbortSignal,
  ): Promise<VaultSecretValue> {
    if (allowedScopes.length === 0) {
      throw new ExecutionError(
        "vault_scope_forbidden",
        "Vault access requires a runtime token bound to the 'personal' or 'work' scope.",
        "forbidden",
      );
    }

    const name = requireKeyName(nameInput);
    let targetScope: VaultScope;
    if (requestedScope !== undefined) {
      const normalized = requireScope(requestedScope);
      if (!allowedScopes.includes(normalized)) {
        throw new ExecutionError(
          "vault_scope_forbidden",
          `Caller is not authorized to access vault scope '${normalized}'.`,
          "forbidden",
        );
      }
      targetScope = normalized;
    } else if (allowedScopes.length === 1) {
      targetScope = allowedScopes[0]!;
    } else {
      throw new ExecutionError(
        "invalid_input",
        "Specify scope ('personal' or 'work') when requesting a secret with multi-scope access.",
        "invalid_input",
      );
    }

    const crypto = this.requireCrypto();
    const upstreamRecord = await this.store.getUpstreamConfig(targetScope);
    if (upstreamRecord) {
      const upstreamConfig = await this.decryptUpstreamRecord(crypto, upstreamRecord);
      const upstreamSecret = await getUpstreamSecret(targetScope, name, upstreamConfig, upstreamRecord.updatedAt, {
        fetcher: this.fetcher,
        signal,
      });
      if (upstreamSecret) {
        return upstreamSecret;
      }
    }

    const localRecord = await this.store.getSecret(targetScope, name);
    if (!localRecord) {
      throw new ExecutionError(
        "vault_secret_not_found",
        `Secret '${name}' was not found in scope '${targetScope}'.`,
        "not_found",
      );
    }

    let plaintext: string;
    try {
      plaintext = await crypto.decrypt(localRecord.ciphertext, buildSecretAad(targetScope, name));
    } catch {
      throw new ExecutionError(
        "vault_decryption_failed",
        `Secret '${name}' could not be decrypted for scope '${targetScope}'.`,
        "internal",
      );
    }

    return {
      name: localRecord.name,
      scope: localRecord.scope,
      folder: localRecord.folder,
      value: plaintext,
      provider: "cloudflare_vault",
      updated_at: localRecord.updatedAt,
      hint: localRecord.hint,
    };
  }

  private requireCrypto(): VaultCrypto {
    if (!this.crypto) {
      throw new ExecutionError(
        "vault_encryption_required",
        "Vault requires encryption. Configure OOMOL_CONNECT_VAULT_MASTER_KEY or OOMOL_CONNECT_ENCRYPTION_KEY.",
        "unavailable",
      );
    }
    return this.crypto;
  }

  private async decryptUpstreamRecord(
    crypto: VaultCrypto,
    record: StoredVaultUpstreamRecord,
  ): Promise<VaultUpstreamConfig> {
    try {
      const plaintext = await crypto.decrypt(record.configCiphertext, buildUpstreamAad(record.scope, record.provider));
      return JSON.parse(plaintext) as VaultUpstreamConfig;
    } catch {
      throw new ExecutionError(
        "vault_decryption_failed",
        `Upstream vault configuration for scope '${record.scope}' could not be decrypted.`,
        "internal",
      );
    }
  }
}

export function resolveVaultMasterKey(options: { vaultMasterKey?: string; encryptionKey?: string }): {
  masterKey?: string;
  keySource: VaultKeySource;
} {
  const dedicated = options.vaultMasterKey?.trim();
  if (dedicated) {
    return { masterKey: dedicated, keySource: "vault_master_key" };
  }
  const shared = options.encryptionKey?.trim();
  if (shared) {
    return { masterKey: shared, keySource: "encryption_key" };
  }
  return { masterKey: undefined, keySource: "none" };
}

export async function createVaultCryptoFromEnv(options: {
  vaultMasterKey?: string;
  encryptionKey?: string;
}): Promise<{ crypto?: VaultCrypto; keySource: VaultKeySource }> {
  const { masterKey, keySource } = resolveVaultMasterKey(options);
  if (!masterKey) {
    return { crypto: undefined, keySource: "none" };
  }
  return { crypto: await VaultCrypto.create(masterKey), keySource };
}

function resolveAllowedScopes(caller: VaultCallerContext): readonly VaultScope[] {
  if (caller.isAdmin) {
    return VAULT_SCOPES;
  }
  if (isVaultScope(caller.scope)) {
    return [caller.scope];
  }
  return [];
}

function requireScope(value: unknown): VaultScope {
  if (!isVaultScope(value)) {
    throw new ExecutionError("invalid_input", "scope must be 'personal' or 'work'.", "invalid_input");
  }
  return value;
}

function requireKeyName(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!isValidVaultKeyName(trimmed)) {
    throw new ExecutionError(
      "invalid_input",
      "Key name must be 1-128 characters starting with a letter or digit and containing only letters, digits, '.', '_', ':', '/', or '-'.",
      "invalid_input",
    );
  }
  return trimmed;
}

function requireFolder(value: unknown): string {
  const normalized = parseVaultFolder(value);
  if (normalized === undefined) {
    throw new ExecutionError(
      "invalid_input",
      "Folder path must be slash-delimited segments (letters, digits, '.', '_', '-'), max depth 6, and must not contain '.' or '..'.",
      "invalid_input",
    );
  }
  return normalized;
}

function normalizeOptionalText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length > maxLength) {
    throw new ExecutionError("invalid_input", `Text field must not exceed ${maxLength} characters.`, "invalid_input");
  }
  return trimmed;
}

function summarizeUpstreamConfig(
  record: StoredVaultUpstreamRecord,
  config: VaultUpstreamConfig,
): VaultUpstreamConfigSummary {
  const base = {
    scope: record.scope,
    provider: record.provider,
    configured: true,
    tokenHint: computeSecretHint(config.serviceToken),
    baseUrl: config.baseUrl,
    label: record.label,
    updated_at: record.updatedAt,
  };
  if (config.provider === "infisical") {
    return {
      ...base,
      workspaceId: config.workspaceId,
      environment: config.environment,
      secretPath: config.secretPath,
    };
  }
  return {
    ...base,
    project: config.project,
    config: config.config,
  };
}
