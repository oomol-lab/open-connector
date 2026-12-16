/** Strict isolation scopes supported by the built-in Cloudflare Vault and external adapters. */
export const VAULT_SCOPES = ["personal", "work"] as const;

export type VaultScope = (typeof VAULT_SCOPES)[number];

export type VaultProviderKind = "cloudflare_vault" | "infisical" | "doppler";

export type VaultUpstreamProviderKind = "infisical" | "doppler";

export type VaultKeySource = "vault_master_key" | "encryption_key" | "none";

const vaultKeyNamePattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

export function isVaultScope(value: unknown): value is VaultScope {
  return value === "personal" || value === "work";
}

export function isVaultUpstreamProvider(value: unknown): value is VaultUpstreamProviderKind {
  return value === "infisical" || value === "doppler";
}

export function isValidVaultKeyName(value: unknown): value is string {
  return typeof value === "string" && value !== "." && value !== ".." && vaultKeyNamePattern.test(value);
}

/**
 * Derive a non-sensitive masked display hint (at most the last 4 characters for secrets >= 8 chars).
 * Short secrets return only bullets so plaintext fragments are never revealed.
 */
export function computeSecretHint(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (trimmed.length < 8) {
    return "••••";
  }
  return `••••${trimmed.slice(-4)}`;
}

/** Non-secret key metadata returned by list endpoints and the admin UI. Never contains plaintext. */
export interface VaultKeyMetadata {
  name: string;
  scope: VaultScope;
  provider: VaultProviderKind;
  updated_at: string;
  hint: string;
  description?: string;
}

/** Decrypted secret payload returned only by `vault.get_secret` to an authorized, scope-matched caller. */
export interface VaultSecretValue {
  name: string;
  scope: VaultScope;
  value: string;
  provider: VaultProviderKind;
  updated_at: string;
  hint: string;
}

/** Stored row for one built-in encrypted secret. */
export interface StoredVaultSecretRecord {
  scope: VaultScope;
  name: string;
  ciphertext: string;
  hint: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

/** Encrypted upstream adapter config stored per scope. */
export interface StoredVaultUpstreamRecord {
  scope: VaultScope;
  provider: VaultUpstreamProviderKind;
  configCiphertext: string;
  label?: string;
  createdAt: string;
  updatedAt: string;
}

/** Decrypted Infisical upstream adapter payload. */
export interface InfisicalUpstreamConfig {
  provider: "infisical";
  serviceToken: string;
  workspaceId: string;
  environment: string;
  secretPath: string;
  baseUrl: string;
}

/** Decrypted Doppler upstream adapter payload. */
export interface DopplerUpstreamConfig {
  provider: "doppler";
  serviceToken: string;
  project?: string;
  config?: string;
  baseUrl: string;
}

export type VaultUpstreamConfig = InfisicalUpstreamConfig | DopplerUpstreamConfig;

/** Admin input for saving or updating an upstream adapter for one scope. */
export interface VaultUpstreamConfigInput {
  scope: VaultScope;
  provider: VaultUpstreamProviderKind;
  serviceToken?: string;
  workspaceId?: string;
  environment?: string;
  secretPath?: string;
  project?: string;
  config?: string;
  baseUrl?: string;
  label?: string;
}

/** Sanitized upstream adapter summary safe for admin UI and API responses (never contains `serviceToken`). */
export interface VaultUpstreamConfigSummary {
  scope: VaultScope;
  provider: VaultUpstreamProviderKind;
  configured: boolean;
  tokenHint: string;
  workspaceId?: string;
  environment?: string;
  secretPath?: string;
  project?: string;
  config?: string;
  baseUrl: string;
  label?: string;
  updated_at: string;
}

export interface VaultStatus {
  encryptionConfigured: boolean;
  keySource: VaultKeySource;
  scopes: readonly VaultScope[];
}

export interface VaultCallerContext {
  scope?: string;
  isAdmin?: boolean;
}

/**
 * Scope-bound runtime access exposed to the `vault` provider executor through `ExecutionContext.vault`.
 * Every call enforces strict `personal` vs `work` isolation.
 */
export interface ScopedVaultAccess {
  listKeys(requestedScope?: string, signal?: AbortSignal): Promise<{ scope?: VaultScope; keys: VaultKeyMetadata[] }>;
  getSecret(name: string, requestedScope?: string, signal?: AbortSignal): Promise<VaultSecretValue>;
}
