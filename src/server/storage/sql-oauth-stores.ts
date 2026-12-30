/**
 * SQL-backed OAuth authorization-server stores shared by SQLite, Cloudflare D1, and PostgreSQL.
 */
import type {
  IOAuthClientStore,
  IOAuthCodeStore,
  IOAuthSigningKeyStore,
  IOAuthTokenStore,
  OAuthAccessTokenRecord,
  OAuthAuthorizationCodeRecord,
  OAuthClientRecord,
  OAuthSigningKeyRecord,
} from "./oauth-as-stores.ts";
import type { SqlParam, SqlStoreExecutor } from "./runtime-sql.ts";

import {
  generateSigningKeyRecord,
  readOAuthClientRow,
  readOAuthCodeRow,
  readOAuthSigningKeyRow,
  readOAuthTokenRow,
} from "./oauth-rows.ts";

export class SqlOAuthClientStore implements IOAuthClientStore {
  private readonly sql: SqlStoreExecutor;

  constructor(sql: SqlStoreExecutor) {
    this.sql = sql;
  }

  async add(record: OAuthClientRecord): Promise<void> {
    await this.sql.run(
      `
        insert into oauth_clients (
          client_id, client_name, registration_type, redirect_uris, scopes,
          token_endpoint_auth_method, client_secret_hash, metadata_document_url, created_at, rotated_at
        )
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        record.clientId,
        record.clientName,
        record.registrationType,
        JSON.stringify(record.redirectUris),
        JSON.stringify(record.scopes),
        record.tokenEndpointAuthMethod,
        record.clientSecretHash ?? null,
        record.metadataDocumentUrl ?? null,
        record.createdAt,
        record.rotatedAt ?? null,
      ],
    );
  }

  async get(clientId: string): Promise<OAuthClientRecord | undefined> {
    const row = await this.sql.first("select * from oauth_clients where client_id = ?", [clientId]);
    return row ? readOAuthClientRow(row) : undefined;
  }

  async list(): Promise<OAuthClientRecord[]> {
    const rows = await this.sql.all("select * from oauth_clients order by created_at desc, client_id desc");
    return rows.map(readOAuthClientRow);
  }

  async update(record: OAuthClientRecord): Promise<void> {
    await this.sql.run(
      `
        update oauth_clients
        set client_name = ?, registration_type = ?, redirect_uris = ?, scopes = ?,
          token_endpoint_auth_method = ?, client_secret_hash = ?, metadata_document_url = ?, rotated_at = ?
        where client_id = ?
      `,
      [
        record.clientName,
        record.registrationType,
        JSON.stringify(record.redirectUris),
        JSON.stringify(record.scopes),
        record.tokenEndpointAuthMethod,
        record.clientSecretHash ?? null,
        record.metadataDocumentUrl ?? null,
        record.rotatedAt ?? null,
        record.clientId,
      ],
    );
  }

  async delete(clientId: string): Promise<boolean> {
    return (await this.sql.run("delete from oauth_clients where client_id = ?", [clientId])) > 0;
  }
}

export class SqlOAuthCodeStore implements IOAuthCodeStore {
  private readonly sql: SqlStoreExecutor;

  constructor(sql: SqlStoreExecutor) {
    this.sql = sql;
  }

  async add(record: OAuthAuthorizationCodeRecord): Promise<void> {
    await this.sql.run(
      `
        insert into oauth_authorization_codes (
          code_hash, client_id, redirect_uri, scope, code_challenge, resource,
          runtime_token_id, issued_at, expires_at, consumed_at
        )
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        record.codeHash,
        record.clientId,
        record.redirectUri,
        record.scope,
        record.codeChallenge ?? null,
        record.resource ?? null,
        record.runtimeTokenId,
        record.issuedAt,
        record.expiresAt,
        record.consumedAt ?? null,
      ],
    );
  }

  async consume(codeHash: string): Promise<OAuthAuthorizationCodeRecord | undefined> {
    // Single conditional UPDATE: atomic single-use even under concurrent exchanges.
    const now = Date.now();
    const row = await this.sql.first(
      `
        update oauth_authorization_codes
        set consumed_at = ?
        where code_hash = ?
          and consumed_at is null
          and expires_at > ?
        returning *
      `,
      [now, codeHash, now],
    );
    return row ? readOAuthCodeRow(row) : undefined;
  }

  async listByClient(clientId: string): Promise<OAuthAuthorizationCodeRecord[]> {
    const rows = await this.sql.all("select * from oauth_authorization_codes where client_id = ?", [clientId]);
    return rows.map(readOAuthCodeRow);
  }

  async deleteByClient(clientId: string): Promise<void> {
    await this.sql.run("delete from oauth_authorization_codes where client_id = ?", [clientId]);
  }

  async deleteExpired(nowMs: number): Promise<void> {
    await this.sql.run("delete from oauth_authorization_codes where expires_at <= ?", [nowMs]);
  }
}

const insertOAuthTokenSql = `
  insert into oauth_tokens (
    token_hash, refresh_token_hash, client_id, runtime_token_id, scope, resource,
    issued_at, expires_at, refresh_expires_at, revoked_at, refresh_consumed_at
  )
  values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const redeemableRefreshGuard =
  "revoked_at is null and refresh_consumed_at is null and refresh_expires_at is not null and refresh_expires_at > ?";

function oauthTokenParams(record: OAuthAccessTokenRecord): SqlParam[] {
  return [
    record.tokenHash,
    record.refreshTokenHash ?? null,
    record.clientId,
    record.runtimeTokenId,
    record.scope,
    record.resource ?? null,
    record.issuedAt,
    record.expiresAt,
    record.refreshExpiresAt ?? null,
    record.revokedAt ?? null,
    record.refreshConsumedAt ?? null,
  ];
}

export class SqlOAuthTokenStore implements IOAuthTokenStore {
  private readonly sql: SqlStoreExecutor;

  constructor(sql: SqlStoreExecutor) {
    this.sql = sql;
  }

  async add(record: OAuthAccessTokenRecord): Promise<void> {
    await this.sql.run(insertOAuthTokenSql, oauthTokenParams(record));
  }

  async findByAccessTokenHash(tokenHash: string): Promise<OAuthAccessTokenRecord | undefined> {
    const row = await this.sql.first("select * from oauth_tokens where token_hash = ?", [tokenHash]);
    return row ? readOAuthTokenRow(row) : undefined;
  }

  async findByRefreshTokenHash(tokenHash: string): Promise<OAuthAccessTokenRecord | undefined> {
    const row = await this.sql.first("select * from oauth_tokens where refresh_token_hash = ?", [tokenHash]);
    return row ? readOAuthTokenRow(row) : undefined;
  }

  async rotateRefreshToken(
    oldRefreshTokenHash: string,
    successor: OAuthAccessTokenRecord,
  ): Promise<OAuthAccessTokenRecord | undefined> {
    // Interactive transaction (PostgreSQL): stamp refresh_consumed_at and insert
    // the successor atomically so a failed insert rolls back the consumption. The hash is
    // retained so a replayed token stays mapped to its grant for revocation.
    if (this.sql.transaction) {
      return this.sql.transaction(async (tx) => {
        const now = Date.now();
        const row = await tx.first(
          `
            update oauth_tokens
            set refresh_consumed_at = ?
            where refresh_token_hash = ?
              and ${redeemableRefreshGuard}
            returning *
          `,
          [now, oldRefreshTokenHash, now],
        );
        if (!row) {
          return undefined;
        }
        await tx.run(insertOAuthTokenSql, oauthTokenParams(successor));
        return readOAuthTokenRow(row);
      });
    }

    // Batch-only atomic path (SQLite & D1): runs in one synchronous/implicit transaction
    // without holding a connection-level transaction open across microtasks.
    const now = Date.now();
    const results = await this.sql.batch([
      {
        sql: `
          insert into oauth_tokens (
            token_hash, refresh_token_hash, client_id, runtime_token_id, scope, resource,
            issued_at, expires_at, refresh_expires_at, revoked_at, refresh_consumed_at
          )
          select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          where exists (
            select 1 from oauth_tokens
            where refresh_token_hash = ? and ${redeemableRefreshGuard}
          )
        `,
        values: [...oauthTokenParams(successor), oldRefreshTokenHash, now],
      },
      {
        sql: `
          update oauth_tokens
          set refresh_consumed_at = ?
          where refresh_token_hash = ?
            and token_hash <> ?
            and ${redeemableRefreshGuard}
          returning *
        `,
        values: [now, oldRefreshTokenHash, successor.tokenHash, now],
      },
    ]);
    const row = results[1]?.[0];
    return row ? readOAuthTokenRow(row) : undefined;
  }

  async listByClient(clientId: string): Promise<OAuthAccessTokenRecord[]> {
    const rows = await this.sql.all("select * from oauth_tokens where client_id = ? order by issued_at, token_hash", [
      clientId,
    ]);
    return rows.map(readOAuthTokenRow);
  }

  async revokeByGrant(clientId: string, runtimeTokenId: string): Promise<number> {
    return this.sql.run(
      `
        update oauth_tokens
        set revoked_at = ?
        where client_id = ? and runtime_token_id = ? and revoked_at is null
      `,
      [Date.now(), clientId, runtimeTokenId],
    );
  }

  async deleteExpired(nowMs: number): Promise<void> {
    await this.sql.run(
      `
        delete from oauth_tokens
        where expires_at <= ?
          and (refresh_expires_at is null or refresh_expires_at <= ?)
      `,
      [nowMs, nowMs],
    );
  }
}

export class SqlOAuthSigningKeyStore implements IOAuthSigningKeyStore {
  private readonly sql: SqlStoreExecutor;

  constructor(sql: SqlStoreExecutor) {
    this.sql = sql;
  }

  async add(record: OAuthSigningKeyRecord): Promise<void> {
    await this.sql.run(
      `
        insert into oauth_signing_keys (kid, private_key, public_key, created_at, retired_at)
        values (?, ?, ?, ?, ?)
      `,
      [
        record.kid,
        JSON.stringify(record.privateKeyJwk),
        JSON.stringify(record.publicKeyJwk),
        record.createdAt,
        record.retiredAt ?? null,
      ],
    );
  }

  async active(): Promise<OAuthSigningKeyRecord> {
    const existing = await this.readActive();
    if (existing) {
      return existing;
    }
    const record = await generateSigningKeyRecord();
    try {
      await this.add(record);
    } catch {
      // A concurrent worker/process inserted a key with the same primary key first; use theirs.
      const raced = await this.readActive();
      if (raced) {
        return raced;
      }
      throw new Error("Failed to persist a new OAuth signing key.");
    }
    return record;
  }

  async all(): Promise<OAuthSigningKeyRecord[]> {
    const rows = await this.sql.all(
      "select * from oauth_signing_keys where retired_at is null order by created_at desc, kid desc",
    );
    return rows.map(readOAuthSigningKeyRow);
  }

  async retire(kid: string): Promise<void> {
    await this.sql.run("update oauth_signing_keys set retired_at = ? where kid = ? and retired_at is null", [
      new Date().toISOString(),
      kid,
    ]);
  }

  private async readActive(): Promise<OAuthSigningKeyRecord | undefined> {
    const row = await this.sql.first(
      "select * from oauth_signing_keys where retired_at is null order by created_at desc, kid desc limit 1",
    );
    return row ? readOAuthSigningKeyRow(row) : undefined;
  }
}
