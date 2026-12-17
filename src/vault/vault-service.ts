import type { ProviderFetch } from "../providers/provider-runtime.ts";
import type { IVaultStore } from "../server/storage/vault-store.ts";
import type { VaultDotEnvEntry, VaultExportDuplicate, VaultExportKeyRef } from "./vault-dotenv.ts";
import type {
  DopplerUpstreamConfig,
  InfisicalUpstreamConfig,
  ScopedVaultAccess,
  StoredVaultSecretRecord,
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
import type { WebAuthnCredentialSummary } from "./vault-webauthn.ts";

import { Buffer } from "node:buffer";
import { ExecutionError } from "../core/execution-error.ts";
import { buildSecretAad, buildUpstreamAad, VaultCrypto } from "./vault-crypto.ts";
import { findDuplicateExportNames, formatDotEnv, suggestDotEnvFilename } from "./vault-dotenv.ts";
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
import {
  generateWebAuthnChallenge,
  toBase64Url,
  VAULT_CHALLENGE_TTL_MS,
  verifyWebAuthnAuthentication,
  verifyWebAuthnRegistration,
  WEBAUTHN_ALG_ES256,
  WEBAUTHN_ALG_RS256,
} from "./vault-webauthn.ts";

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
  fromFolder?: string;
  name: string;
  folder: string;
  description?: string;
  hasDescription?: boolean;
}

export interface RevealVaultSecretInput {
  scope: string;
  folder?: string;
  name: string;
}

export interface ExportVaultDotEnvInput {
  items: ReadonlyArray<{ scope: string; folder?: string; name: string }>;
  allowDuplicates?: boolean;
}

export interface ExportVaultDotEnvResult {
  content: string;
  filename: string;
  count: number;
  duplicates: VaultExportDuplicate[];
}

export interface CompleteWebAuthnRegistrationInput {
  origin: string;
  rawId: string;
  clientDataJSON: string;
  attestationObject: string;
  transports?: string[];
  label?: string;
}

export interface CompleteWebAuthnAuthenticationInput {
  origin: string;
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

const maxVaultExportItems = 200;
const webAuthnUserIdBase64Url = toBase64Url(new TextEncoder().encode("open-connector-vault-owner"));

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
      getSecret: (name, requestedScope, signal, folder) =>
        this.getSecretForCaller(allowedScopes, name, requestedScope, signal, folder),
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

  /** Admin create or rotate one encrypted secret in the built-in Cloudflare Vault (`(scope, folder, name)`). */
  async putSecret(input: PutVaultSecretInput): Promise<VaultKeyMetadata> {
    const crypto = this.requireCrypto();
    const scope = requireScope(input.scope);
    const folder = requireFolder(input.folder);
    const name = requireKeyName(input.name);
    if (typeof input.value !== "string" || input.value.length === 0) {
      throw new ExecutionError("invalid_input", "Secret value must be a non-empty string.", "invalid_input");
    }
    const existing = await this.store.getSecret(scope, name, folder);
    const description =
      input.description !== undefined ? normalizeOptionalText(input.description, 256) : existing?.description;
    const now = new Date().toISOString();
    const ciphertext = await crypto.encrypt(input.value, buildSecretAad(scope, name, folder));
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

  /**
   * Admin move a secret to a different folder (and/or edit description).
   * Re-binds the AES-256-GCM AAD to the destination folder and rejects collisions with HTTP 409 Conflict.
   */
  async moveSecret(input: MoveVaultSecretInput): Promise<VaultKeyMetadata> {
    const crypto = this.requireCrypto();
    const scope = requireScope(input.scope);
    const name = requireKeyName(input.name);
    const targetFolder = requireFolder(input.folder);
    const description = input.hasDescription ? normalizeOptionalText(input.description, 256) : undefined;

    const existing = await this.resolveSingleSecretForAdmin(scope, name, input.fromFolder);
    if (!existing) {
      throw new ExecutionError(
        "vault_secret_not_found",
        `Secret '${name}' was not found in scope '${scope}'.`,
        "not_found",
      );
    }

    const plaintext = await decryptSecretRecord(crypto, existing);
    const nextCiphertext = await crypto.encrypt(plaintext, buildSecretAad(scope, name, targetFolder));
    const result = await this.store.moveSecret(scope, existing.folder, name, {
      folder: targetFolder,
      ciphertext: nextCiphertext,
      description,
      hasDescription: input.hasDescription,
      updatedAt: new Date().toISOString(),
    });
    if (result.status === "conflict") {
      throw new ExecutionError(
        "vault_secret_conflict",
        `Secret '${name}' already exists in folder '${formatFolderDisplay(targetFolder)}' (scope '${scope}').`,
        "conflict",
      );
    }
    if (result.status === "not_found") {
      throw new ExecutionError(
        "vault_secret_not_found",
        `Secret '${name}' was not found in scope '${scope}'.`,
        "not_found",
      );
    }
    const updated = result.record;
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

  /** Admin delete one built-in secret (`(scope, folder, name)`). Rejects ambiguous deletes when folder is omitted. */
  async deleteSecret(scopeInput: string, nameInput: string, folderInput?: string): Promise<boolean> {
    const scope = requireScope(scopeInput);
    const name = requireKeyName(nameInput);
    if (folderInput !== undefined) {
      const folder = requireFolder(folderInput);
      return this.store.deleteSecret(scope, name, folder);
    }
    const existing = await this.resolveSingleSecretForAdmin(scope, name, undefined);
    if (!existing) {
      return false;
    }
    return this.store.deleteSecret(scope, name, existing.folder);
  }

  /**
   * Admin on-demand decrypt of one built-in secret (`(scope, folder, name)`) for clipboard copy or brief reveal.
   * Caller must already have passed admin authentication; never logs plaintext.
   */
  async revealAdminSecret(input: RevealVaultSecretInput): Promise<VaultSecretValue> {
    const crypto = this.requireCrypto();
    const scope = requireScope(input.scope);
    const folder = requireFolder(input.folder);
    const name = requireKeyName(input.name);
    const record = await this.store.getSecret(scope, name, folder);
    if (!record) {
      throw new ExecutionError(
        "vault_secret_not_found",
        `Secret '${name}' was not found in folder '${formatFolderDisplay(folder)}' (scope '${scope}').`,
        "not_found",
      );
    }
    const plaintext = await decryptSecretRecord(crypto, record);
    return {
      name: record.name,
      scope: record.scope,
      folder: record.folder,
      value: plaintext,
      provider: "cloudflare_vault",
      updated_at: record.updatedAt,
      hint: record.hint,
    };
  }

  /**
   * Admin bulk export of selected built-in secrets as a shell-safe `.env` payload.
   * Rejects colliding env variable names with HTTP 409 unless `allowDuplicates: true` is explicitly confirmed.
   */
  async exportAdminDotEnv(input: ExportVaultDotEnvInput): Promise<ExportVaultDotEnvResult> {
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new ExecutionError("invalid_input", "Select at least one key to export.", "invalid_input");
    }
    if (input.items.length > maxVaultExportItems) {
      throw new ExecutionError(
        "invalid_input",
        `Cannot export more than ${maxVaultExportItems} keys in a single request.`,
        "invalid_input",
      );
    }

    const refs: VaultExportKeyRef[] = [];
    const seen = new Set<string>();
    for (const raw of input.items) {
      const scope = requireScope(raw.scope);
      const folder = requireFolder(raw.folder);
      const name = requireKeyName(raw.name);
      const dedupeKey = `${scope}\0${folder}\0${name}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      refs.push({ scope, folder, name });
    }

    const duplicates = findDuplicateExportNames(refs);
    if (duplicates.length > 0 && !input.allowDuplicates) {
      const summary = duplicates.map((dup) => `${dup.name} (${dup.locations.join(", ")})`).join("; ");
      throw new ExecutionError(
        "vault_export_duplicate_names",
        `Duplicate key names detected in selection: ${summary}. Narrow your selection or confirm duplicate export.`,
        "conflict",
      );
    }

    const crypto = this.requireCrypto();
    const entries: VaultDotEnvEntry[] = [];
    for (const ref of refs) {
      const record = await this.store.getSecret(ref.scope, ref.name, ref.folder);
      if (!record) {
        throw new ExecutionError(
          "vault_secret_not_found",
          `Secret '${ref.name}' was not found in folder '${formatFolderDisplay(ref.folder)}' (scope '${ref.scope}').`,
          "not_found",
        );
      }
      const value = await decryptSecretRecord(crypto, record);
      entries.push({
        scope: record.scope,
        folder: record.folder,
        name: record.name,
        value,
      });
    }

    return {
      content: formatDotEnv(entries),
      filename: suggestDotEnvFilename(refs),
      count: entries.length,
      duplicates,
    };
  }

  /** List registered Touch ID / Face ID WebAuthn passkeys (public metadata only). */
  async listWebAuthnCredentials(): Promise<WebAuthnCredentialSummary[]> {
    const records = await this.store.listWebAuthnCredentials();
    return records.map((record) => ({
      credentialId: record.credentialId,
      label: record.label,
      algorithm: record.algorithm,
      transports: record.transports,
      createdAt: record.createdAt,
      lastUsedAt: record.lastUsedAt,
    }));
  }

  async hasWebAuthnCredentials(): Promise<boolean> {
    const records = await this.store.listWebAuthnCredentials();
    return records.length > 0;
  }

  /** Begin registering a hardware platform authenticator (Touch ID / Face ID). */
  async beginWebAuthnRegistration(origin: string): Promise<{
    challenge: string;
    rp: { id: string; name: string };
    user: { id: string; name: string; displayName: string };
    pubKeyCredParams: Array<{ type: "public-key"; alg: number }>;
    timeout: number;
    attestation: "none";
    authenticatorSelection: {
      authenticatorAttachment: "platform";
      userVerification: "required";
      residentKey: "preferred";
    };
    excludeCredentials: Array<{ type: "public-key"; id: string; transports?: string[] }>;
  }> {
    const rpId = resolveRpIdFromOrigin(origin);
    const challenge = generateWebAuthnChallenge();
    const nowMs = Date.now();
    await this.store.insertWebAuthnChallenge({
      challenge,
      kind: "register",
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + VAULT_CHALLENGE_TTL_MS).toISOString(),
    });
    const existing = await this.store.listWebAuthnCredentials();
    return {
      challenge,
      rp: { id: rpId, name: "Open Connector Vault" },
      user: {
        id: webAuthnUserIdBase64Url,
        name: "vault-admin",
        displayName: "Vault Owner",
      },
      pubKeyCredParams: [
        { type: "public-key", alg: WEBAUTHN_ALG_ES256 },
        { type: "public-key", alg: WEBAUTHN_ALG_RS256 },
      ],
      timeout: 60_000,
      attestation: "none",
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "preferred",
      },
      excludeCredentials: existing.map((cred) => ({
        type: "public-key",
        id: cred.credentialId,
        transports: cred.transports.length > 0 ? cred.transports : undefined,
      })),
    };
  }

  /** Verify and store a newly registered Touch ID / Face ID credential. */
  async completeWebAuthnRegistration(input: CompleteWebAuthnRegistrationInput): Promise<WebAuthnCredentialSummary> {
    const rpId = resolveRpIdFromOrigin(input.origin);
    const expectedOrigin = new URL(input.origin).origin;
    const challenge = extractChallengeFromClientData(input.clientDataJSON);
    const consumed = await this.store.consumeWebAuthnChallenge(challenge, "register", new Date().toISOString());
    if (!consumed) {
      throw new ExecutionError(
        "vault_webauthn_challenge_invalid",
        "Biometric registration challenge is missing, expired, or already used.",
        "invalid_input",
      );
    }

    let verified: Awaited<ReturnType<typeof verifyWebAuthnRegistration>>;
    try {
      verified = await verifyWebAuthnRegistration({
        expectedChallenge: challenge,
        expectedOrigin,
        expectedRpId: rpId,
        rawId: input.rawId,
        clientDataJSON: input.clientDataJSON,
        attestationObject: input.attestationObject,
      });
    } catch (error) {
      throw new ExecutionError(
        "vault_webauthn_invalid",
        error instanceof Error ? error.message : "Biometric registration verification failed.",
        "invalid_input",
      );
    }

    const existing = await this.store.getWebAuthnCredential(verified.credentialId);
    if (existing) {
      throw new ExecutionError("vault_webauthn_duplicate", "This biometric device is already registered.", "conflict");
    }

    const now = new Date().toISOString();
    const label = normalizeOptionalText(input.label, 80) ?? "Touch ID / Face ID";
    const transports = Array.isArray(input.transports)
      ? input.transports.filter((item): item is string => typeof item === "string").slice(0, 8)
      : [];

    await this.store.insertWebAuthnCredential({
      credentialId: verified.credentialId,
      publicKeySpki: verified.publicKeySpki,
      algorithm: verified.algorithm,
      signCount: verified.signCount,
      label,
      transports,
      createdAt: now,
      lastUsedAt: now,
    });

    return {
      credentialId: verified.credentialId,
      label,
      algorithm: verified.algorithm,
      transports,
      createdAt: now,
      lastUsedAt: now,
    };
  }

  /** Begin a WebAuthn biometric assertion prompt (`userVerification: "required"`). */
  async beginWebAuthnAuthentication(origin: string): Promise<{
    challenge: string;
    rpId: string;
    timeout: number;
    userVerification: "required";
    allowCredentials: Array<{ type: "public-key"; id: string; transports?: string[] }>;
  }> {
    const credentials = await this.store.listWebAuthnCredentials();
    if (credentials.length === 0) {
      throw new ExecutionError(
        "vault_biometric_setup_required",
        "No Touch ID / Face ID passkey is registered yet.",
        "invalid_input",
      );
    }
    const rpId = resolveRpIdFromOrigin(origin);
    const challenge = generateWebAuthnChallenge();
    const nowMs = Date.now();
    await this.store.insertWebAuthnChallenge({
      challenge,
      kind: "authenticate",
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + VAULT_CHALLENGE_TTL_MS).toISOString(),
    });
    return {
      challenge,
      rpId,
      timeout: 60_000,
      userVerification: "required",
      allowCredentials: credentials.map((cred) => ({
        type: "public-key",
        id: cred.credentialId,
        transports: cred.transports.length > 0 ? cred.transports : undefined,
      })),
    };
  }

  /** Verify a WebAuthn Touch ID / Face ID assertion signature and update signCount. */
  async completeWebAuthnAuthentication(
    input: CompleteWebAuthnAuthenticationInput,
  ): Promise<{ credentialId: string; label: string; signCount: number }> {
    const rpId = resolveRpIdFromOrigin(input.origin);
    const expectedOrigin = new URL(input.origin).origin;
    const challenge = extractChallengeFromClientData(input.clientDataJSON);
    const consumed = await this.store.consumeWebAuthnChallenge(challenge, "authenticate", new Date().toISOString());
    if (!consumed) {
      throw new ExecutionError(
        "vault_webauthn_challenge_invalid",
        "Biometric authentication challenge is missing, expired, or already used.",
        "invalid_input",
      );
    }

    const credential = await this.store.getWebAuthnCredential(input.credentialId);
    if (!credential) {
      throw new ExecutionError(
        "vault_webauthn_not_found",
        "Biometric credential is not recognized for this vault.",
        "not_found",
      );
    }

    let verified: Awaited<ReturnType<typeof verifyWebAuthnAuthentication>>;
    try {
      verified = await verifyWebAuthnAuthentication({
        expectedChallenge: challenge,
        expectedOrigin,
        expectedRpId: rpId,
        credential,
        clientDataJSON: input.clientDataJSON,
        authenticatorData: input.authenticatorData,
        signature: input.signature,
      });
    } catch (error) {
      throw new ExecutionError(
        "vault_webauthn_invalid",
        error instanceof Error ? error.message : "Biometric verification failed.",
        "forbidden",
      );
    }

    await this.store.updateWebAuthnCredentialUsage(
      credential.credentialId,
      verified.signCount,
      new Date().toISOString(),
    );
    return {
      credentialId: credential.credentialId,
      label: credential.label,
      signCount: verified.signCount,
    };
  }

  /** Remove one registered biometric passkey device. */
  async deleteWebAuthnCredential(credentialId: string): Promise<boolean> {
    const trimmed = credentialId.trim();
    if (!trimmed) {
      throw new ExecutionError("invalid_input", "credentialId is required.", "invalid_input");
    }
    return this.store.deleteWebAuthnCredential(trimmed);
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
      const byNamespace = new Map<string, VaultKeyMetadata>();
      const localRecords = await this.store.listSecrets(scope);
      for (const record of localRecords) {
        byNamespace.set(`${record.folder}\0${record.name}`, {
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
          byNamespace.set(`${item.folder}\0${item.name}`, item);
        }
      }

      const scopeItems = [...byNamespace.values()]
        .filter((item) => matchesVaultFolder(item.folder, folderFilter))
        .sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
      keys.push(...scopeItems);
    }

    return resolvedScope ? { scope: resolvedScope, keys } : { keys };
  }

  private async getSecretForCaller(
    allowedScopes: readonly VaultScope[],
    nameInput: string,
    requestedScope?: string,
    signal?: AbortSignal,
    folderInput?: string,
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
    const explicitFolder = folderInput !== undefined ? requireFolder(folderInput) : undefined;

    if (explicitFolder === undefined) {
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
    }

    let localRecord: StoredVaultSecretRecord | undefined;
    if (explicitFolder !== undefined) {
      localRecord = await this.store.getSecret(targetScope, name, explicitFolder);
    } else {
      const matches = await this.store.listSecretsByName(targetScope, name);
      if (matches.length === 1) {
        localRecord = matches[0];
      } else if (matches.length > 1) {
        throw ambiguousSecretError(targetScope, name, matches);
      } else {
        const split = splitFolderAndKeyName(name);
        if (split) {
          localRecord = await this.store.getSecret(targetScope, split.name, split.folder);
        }
      }
    }

    if (!localRecord) {
      const location =
        explicitFolder !== undefined
          ? `folder '${formatFolderDisplay(explicitFolder)}' in scope '${targetScope}'`
          : `scope '${targetScope}'`;
      throw new ExecutionError("vault_secret_not_found", `Secret '${name}' was not found in ${location}.`, "not_found");
    }

    const plaintext = await decryptSecretRecord(crypto, localRecord);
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

  private async resolveSingleSecretForAdmin(
    scope: VaultScope,
    name: string,
    folderInput: string | undefined,
  ): Promise<StoredVaultSecretRecord | undefined> {
    if (folderInput !== undefined) {
      const folder = requireFolder(folderInput);
      return this.store.getSecret(scope, name, folder);
    }
    const matches = await this.store.listSecretsByName(scope, name);
    if (matches.length === 0) {
      return undefined;
    }
    if (matches.length > 1) {
      throw ambiguousSecretError(scope, name, matches);
    }
    return matches[0];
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

function resolveRpIdFromOrigin(origin: string): string {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new ExecutionError("invalid_input", "A valid request origin is required for WebAuthn.", "invalid_input");
  }
  return parsed.hostname;
}

function extractChallengeFromClientData(clientDataBase64Url: string): string {
  try {
    const raw = Buffer.from(clientDataBase64Url, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.challenge === "string" && parsed.challenge.length > 0) {
      return parsed.challenge;
    }
  } catch {
    // Fall through to invalid error.
  }
  throw new ExecutionError("vault_webauthn_invalid", "Malformed WebAuthn clientDataJSON.", "invalid_input");
}

function formatFolderDisplay(folder: string): string {
  return folder || "/";
}

function ambiguousSecretError(
  scope: VaultScope,
  name: string,
  matches: readonly StoredVaultSecretRecord[],
): ExecutionError {
  const folders = matches.map((item) => formatFolderDisplay(item.folder)).join(", ");
  return new ExecutionError(
    "vault_secret_ambiguous",
    `Secret '${name}' exists in multiple folders in scope '${scope}': ${folders}. Specify 'folder' to select one.`,
    "conflict",
  );
}

function splitFolderAndKeyName(path: string): { folder: string; name: string } | undefined {
  const slashIndex = path.lastIndexOf("/");
  if (slashIndex <= 0 || slashIndex === path.length - 1) {
    return undefined;
  }
  const folder = parseVaultFolder(path.slice(0, slashIndex));
  const name = path.slice(slashIndex + 1);
  if (!folder || !isValidVaultKeyName(name)) {
    return undefined;
  }
  return { folder, name };
}

async function decryptSecretRecord(crypto: VaultCrypto, record: StoredVaultSecretRecord): Promise<string> {
  try {
    return await crypto.decrypt(record.ciphertext, buildSecretAad(record.scope, record.name, record.folder));
  } catch {
    if (record.folder) {
      try {
        // Backwards compatibility for pre-namespace rows stored in a folder with legacy `(scope, name)` AAD.
        return await crypto.decrypt(record.ciphertext, buildSecretAad(record.scope, record.name));
      } catch {
        // Fall through to unified decryption error.
      }
    }
    throw new ExecutionError(
      "vault_decryption_failed",
      `Secret '${record.name}' could not be decrypted for scope '${record.scope}'.`,
      "internal",
    );
  }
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
