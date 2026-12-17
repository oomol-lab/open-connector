import type {
  StoredVaultSecretRecord,
  StoredVaultUpstreamRecord,
  VaultScope,
  VaultUpstreamProviderKind,
} from "../../vault/vault-types.ts";
import type { RequestTransaction } from "./connection-request-store.ts";
import type { RuntimeRow } from "./runtime-sql.ts";

import { readString } from "./runtime-sql.ts";

export interface IVaultStore {
  listSecrets(scope?: VaultScope): Promise<StoredVaultSecretRecord[]>;
  getSecret(scope: VaultScope, name: string): Promise<StoredVaultSecretRecord | undefined>;
  upsertSecret(record: StoredVaultSecretRecord): Promise<void>;
  updateSecretMetadata(
    scope: VaultScope,
    name: string,
    update: { folder: string; description?: string; hasDescription?: boolean; updatedAt: string },
  ): Promise<StoredVaultSecretRecord | undefined>;
  deleteSecret(scope: VaultScope, name: string): Promise<boolean>;
  listUpstreamConfigs(): Promise<StoredVaultUpstreamRecord[]>;
  getUpstreamConfig(scope: VaultScope): Promise<StoredVaultUpstreamRecord | undefined>;
  upsertUpstreamConfig(record: StoredVaultUpstreamRecord): Promise<void>;
  deleteUpstreamConfig(scope: VaultScope): Promise<boolean>;
}

/**
 * Persistent storage for encrypted Vault secrets and per-scope upstream adapter configs.
 * Shares one SQL dialect across Cloudflare D1, Node SQLite, and PostgreSQL through `RequestTransaction`.
 */
export class SqlVaultStore implements IVaultStore {
  private readonly transaction: RequestTransaction;

  constructor(transaction: RequestTransaction) {
    this.transaction = transaction;
  }

  async listSecrets(scope?: VaultScope): Promise<StoredVaultSecretRecord[]> {
    const [rows] = await this.transaction([
      scope
        ? {
            sql: `
              select scope, name, folder, ciphertext, hint, description, created_at, updated_at
              from vault_secrets
              where scope = ?
              order by folder asc, name asc
            `,
            values: [scope],
          }
        : {
            sql: `
              select scope, name, folder, ciphertext, hint, description, created_at, updated_at
              from vault_secrets
              order by scope asc, folder asc, name asc
            `,
            values: [],
          },
    ]);
    return (rows ?? []).map(readSecretRow);
  }

  async getSecret(scope: VaultScope, name: string): Promise<StoredVaultSecretRecord | undefined> {
    const [rows] = await this.transaction([
      {
        sql: `
          select scope, name, folder, ciphertext, hint, description, created_at, updated_at
          from vault_secrets
          where scope = ? and name = ?
        `,
        values: [scope, name],
      },
    ]);
    const row = rows?.[0];
    return row ? readSecretRow(row) : undefined;
  }

  async upsertSecret(record: StoredVaultSecretRecord): Promise<void> {
    await this.transaction([
      {
        sql: `
          insert into vault_secrets (scope, name, folder, ciphertext, hint, description, created_at, updated_at)
          values (?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(scope, name) do update set
            folder = excluded.folder,
            ciphertext = excluded.ciphertext,
            hint = excluded.hint,
            description = excluded.description,
            updated_at = excluded.updated_at
        `,
        values: [
          record.scope,
          record.name,
          record.folder,
          record.ciphertext,
          record.hint,
          record.description ?? null,
          record.createdAt,
          record.updatedAt,
        ],
      },
    ]);
  }

  async updateSecretMetadata(
    scope: VaultScope,
    name: string,
    update: { folder: string; description?: string; hasDescription?: boolean; updatedAt: string },
  ): Promise<StoredVaultSecretRecord | undefined> {
    const [rows] = await this.transaction([
      update.hasDescription
        ? {
            sql: `
              update vault_secrets
              set folder = ?, description = ?, updated_at = ?
              where scope = ? and name = ?
              returning scope, name, folder, ciphertext, hint, description, created_at, updated_at
            `,
            values: [update.folder, update.description ?? null, update.updatedAt, scope, name],
          }
        : {
            sql: `
              update vault_secrets
              set folder = ?, updated_at = ?
              where scope = ? and name = ?
              returning scope, name, folder, ciphertext, hint, description, created_at, updated_at
            `,
            values: [update.folder, update.updatedAt, scope, name],
          },
    ]);
    const row = rows?.[0];
    return row ? readSecretRow(row) : undefined;
  }

  async deleteSecret(scope: VaultScope, name: string): Promise<boolean> {
    const [rows] = await this.transaction([
      {
        sql: "delete from vault_secrets where scope = ? and name = ? returning name",
        values: [scope, name],
      },
    ]);
    return (rows?.length ?? 0) > 0;
  }

  async listUpstreamConfigs(): Promise<StoredVaultUpstreamRecord[]> {
    const [rows] = await this.transaction([
      {
        sql: `
          select scope, provider, config_ciphertext, label, created_at, updated_at
          from vault_upstream_configs
          order by scope asc
        `,
        values: [],
      },
    ]);
    return (rows ?? []).map(readUpstreamRow);
  }

  async getUpstreamConfig(scope: VaultScope): Promise<StoredVaultUpstreamRecord | undefined> {
    const [rows] = await this.transaction([
      {
        sql: `
          select scope, provider, config_ciphertext, label, created_at, updated_at
          from vault_upstream_configs
          where scope = ?
        `,
        values: [scope],
      },
    ]);
    const row = rows?.[0];
    return row ? readUpstreamRow(row) : undefined;
  }

  async upsertUpstreamConfig(record: StoredVaultUpstreamRecord): Promise<void> {
    await this.transaction([
      {
        sql: `
          insert into vault_upstream_configs (scope, provider, config_ciphertext, label, created_at, updated_at)
          values (?, ?, ?, ?, ?, ?)
          on conflict(scope) do update set
            provider = excluded.provider,
            config_ciphertext = excluded.config_ciphertext,
            label = excluded.label,
            updated_at = excluded.updated_at
        `,
        values: [
          record.scope,
          record.provider,
          record.configCiphertext,
          record.label ?? null,
          record.createdAt,
          record.updatedAt,
        ],
      },
    ]);
  }

  async deleteUpstreamConfig(scope: VaultScope): Promise<boolean> {
    const [rows] = await this.transaction([
      {
        sql: "delete from vault_upstream_configs where scope = ? returning scope",
        values: [scope],
      },
    ]);
    return (rows?.length ?? 0) > 0;
  }
}

function readSecretRow(row: RuntimeRow): StoredVaultSecretRecord {
  return {
    scope: readString(row, "scope") as VaultScope,
    name: readString(row, "name"),
    folder: row.folder == null ? "" : readString(row, "folder"),
    ciphertext: readString(row, "ciphertext"),
    hint: readString(row, "hint"),
    description: row.description == null ? undefined : readString(row, "description"),
    createdAt: readString(row, "created_at"),
    updatedAt: readString(row, "updated_at"),
  };
}

function readUpstreamRow(row: RuntimeRow): StoredVaultUpstreamRecord {
  return {
    scope: readString(row, "scope") as VaultScope,
    provider: readString(row, "provider") as VaultUpstreamProviderKind,
    configCiphertext: readString(row, "config_ciphertext"),
    label: row.label == null ? undefined : readString(row, "label"),
    createdAt: readString(row, "created_at"),
    updatedAt: readString(row, "updated_at"),
  };
}
