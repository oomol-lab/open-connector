/**
 * Row decoding and signing-key creation shared by the SQL-backed OAuth stores (SQLite, PostgreSQL and D1).
 */
import type {
  OAuthAccessTokenRecord,
  OAuthAuthorizationCodeRecord,
  OAuthClientRecord,
  OAuthSigningKeyRecord,
} from "./oauth-as-stores.ts";
import type { RuntimeRow } from "./runtime-sql.ts";

import { parseJson, readOptionalString, readString } from "./runtime-sql.ts";

export async function generateSigningKeyRecord(): Promise<OAuthSigningKeyRecord> {
  // `jose` is a lazy-only package (see eager-imports.test.ts): dynamic import only.
  const { exportJWK, generateKeyPair } = await import("jose");
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  return {
    kid: crypto.randomUUID(),
    privateKeyJwk: await exportJWK(privateKey),
    publicKeyJwk: await exportJWK(publicKey),
    createdAt: new Date().toISOString(),
  };
}

export function readOAuthClientRow(row: RuntimeRow): OAuthClientRecord {
  return {
    clientId: readString(row, "client_id"),
    clientName: readString(row, "client_name"),
    registrationType: readString(row, "registration_type") as OAuthClientRecord["registrationType"],
    redirectUris: parseJson<string[]>(readString(row, "redirect_uris")),
    scopes: parseJson<string[]>(readString(row, "scopes")),
    tokenEndpointAuthMethod: readString(
      row,
      "token_endpoint_auth_method",
    ) as OAuthClientRecord["tokenEndpointAuthMethod"],
    clientSecretHash: readOptionalString(row, "client_secret_hash"),
    metadataDocumentUrl: readOptionalString(row, "metadata_document_url"),
    createdAt: readString(row, "created_at"),
    rotatedAt: readOptionalString(row, "rotated_at"),
  };
}

export function readOAuthCodeRow(row: RuntimeRow): OAuthAuthorizationCodeRecord {
  return {
    codeHash: readString(row, "code_hash"),
    clientId: readString(row, "client_id"),
    redirectUri: readString(row, "redirect_uri"),
    scope: readString(row, "scope"),
    codeChallenge: readOptionalString(row, "code_challenge"),
    resource: readOptionalString(row, "resource"),
    runtimeTokenId: readString(row, "runtime_token_id"),
    issuedAt: readString(row, "issued_at"),
    expiresAt: Number(row.expires_at),
    consumedAt: readOptionalEpochMs(row, "consumed_at"),
  };
}

export function readOAuthTokenRow(row: RuntimeRow): OAuthAccessTokenRecord {
  return {
    tokenHash: readString(row, "token_hash"),
    refreshTokenHash: readOptionalString(row, "refresh_token_hash"),
    clientId: readString(row, "client_id"),
    runtimeTokenId: readString(row, "runtime_token_id"),
    scope: readString(row, "scope"),
    resource: readOptionalString(row, "resource"),
    issuedAt: readString(row, "issued_at"),
    expiresAt: Number(row.expires_at),
    refreshExpiresAt: readOptionalEpochMs(row, "refresh_expires_at"),
    revokedAt: readOptionalEpochMs(row, "revoked_at"),
    refreshConsumedAt: readOptionalEpochMs(row, "refresh_consumed_at"),
  };
}

export function readOAuthSigningKeyRow(row: RuntimeRow): OAuthSigningKeyRecord {
  return {
    kid: readString(row, "kid"),
    privateKeyJwk: parseJson<JsonWebKey>(readString(row, "private_key")),
    publicKeyJwk: parseJson<JsonWebKey>(readString(row, "public_key")),
    createdAt: readString(row, "created_at"),
    retiredAt: readOptionalString(row, "retired_at"),
  };
}

// node-pg returns bigint (int8) columns as strings; epoch-ms values are numbers in TS.
function readOptionalEpochMs(row: RuntimeRow, key: string): number | undefined {
  return row[key] == null ? undefined : Number(row[key]);
}
