import { Buffer } from "node:buffer";
import { constantTimeEqual } from "../server/api/auth-utils.ts";

export const WEBAUTHN_ALG_ES256 = -7;
export const WEBAUTHN_ALG_RS256 = -257;
export const WEBAUTHN_SUPPORTED_ALGORITHMS: readonly number[] = [WEBAUTHN_ALG_ES256, WEBAUTHN_ALG_RS256];

export const VAULT_UNLOCK_COOKIE_NAME = "oomol_connect_vault_unlock";
export const VAULT_UNLOCK_TTL_SECONDS = 300;
export const VAULT_UNLOCK_TTL_MS: number = VAULT_UNLOCK_TTL_SECONDS * 1000;
export const VAULT_CHALLENGE_TTL_MS: number = 2 * 60 * 1000;

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_ATTESTED_CREDENTIAL_DATA = 0x40;

export interface StoredWebAuthnCredential {
  credentialId: string;
  publicKeySpki: string;
  algorithm: number;
  signCount: number;
  label: string;
  transports: string[];
  createdAt: string;
  lastUsedAt?: string;
}

export interface WebAuthnCredentialSummary {
  credentialId: string;
  label: string;
  algorithm: number;
  transports: string[];
  createdAt: string;
  lastUsedAt?: string;
}

export interface StoredWebAuthnChallenge {
  challenge: string;
  kind: "register" | "authenticate";
  expiresAt: string;
  createdAt: string;
}

export interface VerifyRegistrationInput {
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
  rawId: string;
  clientDataJSON: string;
  attestationObject: string;
}

export interface VerifiedRegistration {
  credentialId: string;
  publicKeySpki: string;
  algorithm: number;
  signCount: number;
}

export interface VerifyAuthenticationInput {
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
  credential: StoredWebAuthnCredential;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export interface VerifiedAuthentication {
  signCount: number;
}

/** Generate a cryptographically random 32-byte base64url challenge. */
export function generateWebAuthnChallenge(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Verify a WebAuthn registration attestation (`navigator.credentials.create`) natively using Web Crypto.
 * Enforces exact challenge, origin, rpIdHash, UP+UV biometric flags, and extracts a canonical SPKI public key.
 */
export async function verifyWebAuthnRegistration(input: VerifyRegistrationInput): Promise<VerifiedRegistration> {
  const clientDataBytes = fromBase64Url(input.clientDataJSON);
  const clientData = parseClientDataJson(clientDataBytes);
  if (clientData.type !== "webauthn.create") {
    throw new Error("Invalid WebAuthn clientData type for registration.");
  }
  if (!constantTimeEqual(clientData.challenge, input.expectedChallenge)) {
    throw new Error("WebAuthn registration challenge mismatch.");
  }
  if (clientData.origin !== input.expectedOrigin) {
    throw new Error(`WebAuthn origin mismatch: expected '${input.expectedOrigin}'.`);
  }

  const attestationBytes = fromBase64Url(input.attestationObject);
  const attestation = decodeCbor(attestationBytes).value;
  if (!(attestation instanceof Map)) {
    throw new Error("WebAuthn attestationObject must be a CBOR map.");
  }
  const authDataValue = attestation.get("authData");
  if (!(authDataValue instanceof Uint8Array)) {
    throw new Error("WebAuthn attestationObject is missing authData.");
  }
  if (authDataValue.byteLength < 55) {
    throw new Error("WebAuthn authData is truncated.");
  }

  await assertRpIdHash(authDataValue.subarray(0, 32), input.expectedRpId);

  const flags = authDataValue[32]!;
  if ((flags & FLAG_USER_PRESENT) === 0) {
    throw new Error("WebAuthn registration requires user presence (UP).");
  }
  if ((flags & FLAG_USER_VERIFIED) === 0) {
    throw new Error("WebAuthn registration requires biometric user verification (UV).");
  }
  if ((flags & FLAG_ATTESTED_CREDENTIAL_DATA) === 0) {
    throw new Error("WebAuthn registration is missing attested credential data.");
  }

  const view = new DataView(authDataValue.buffer, authDataValue.byteOffset, authDataValue.byteLength);
  const signCount = view.getUint32(33, false);
  const credIdLength = view.getUint16(53, false);
  if (credIdLength === 0 || 55 + credIdLength >= authDataValue.byteLength) {
    throw new Error("WebAuthn credential ID length is invalid.");
  }

  const credIdBytes = authDataValue.subarray(55, 55 + credIdLength);
  const credentialId = toBase64Url(credIdBytes);
  if (input.rawId && !constantTimeEqual(credentialId, input.rawId)) {
    throw new Error("WebAuthn credential ID does not match rawId.");
  }

  const coseSlice = authDataValue.subarray(55 + credIdLength);
  const coseKey = decodeCbor(coseSlice).value;
  if (!(coseKey instanceof Map)) {
    throw new Error("WebAuthn COSE public key must be a CBOR map.");
  }

  const { publicKeySpki, algorithm } = await cosePublicKeyToSpki(coseKey);
  return {
    credentialId,
    publicKeySpki,
    algorithm,
    signCount,
  };
}

/**
 * Verify a WebAuthn authentication assertion (`navigator.credentials.get`) natively using Web Crypto.
 * Enforces exact challenge, origin, rpIdHash, UP+UV biometric flags, signCount monotonicity, and ES256/RS256 signature.
 */
export async function verifyWebAuthnAuthentication(input: VerifyAuthenticationInput): Promise<VerifiedAuthentication> {
  const clientDataBytes = fromBase64Url(input.clientDataJSON);
  const clientData = parseClientDataJson(clientDataBytes);
  if (clientData.type !== "webauthn.get") {
    throw new Error("Invalid WebAuthn clientData type for authentication.");
  }
  if (!constantTimeEqual(clientData.challenge, input.expectedChallenge)) {
    throw new Error("WebAuthn authentication challenge mismatch.");
  }
  if (clientData.origin !== input.expectedOrigin) {
    throw new Error(`WebAuthn origin mismatch: expected '${input.expectedOrigin}'.`);
  }

  const authDataBytes = fromBase64Url(input.authenticatorData);
  if (authDataBytes.byteLength < 37) {
    throw new Error("WebAuthn authenticatorData is truncated.");
  }

  await assertRpIdHash(authDataBytes.subarray(0, 32), input.expectedRpId);

  const flags = authDataBytes[32]!;
  if ((flags & FLAG_USER_PRESENT) === 0) {
    throw new Error("WebAuthn authentication requires user presence (UP).");
  }
  if ((flags & FLAG_USER_VERIFIED) === 0) {
    throw new Error("WebAuthn authentication requires biometric user verification (UV).");
  }

  const view = new DataView(authDataBytes.buffer, authDataBytes.byteOffset, authDataBytes.byteLength);
  const incomingSignCount = view.getUint32(33, false);
  // Per W3C WebAuthn spec: authenticators like Apple Touch ID may report signCount === 0 on every assertion.
  // When either counter is non-zero, signCount must strictly increase to catch cloned/replayed authenticators.
  if ((input.credential.signCount > 0 || incomingSignCount > 0) && incomingSignCount <= input.credential.signCount) {
    throw new Error("WebAuthn authenticator sign count did not advance (possible replay or cloned credential).");
  }

  const clientDataHash = new Uint8Array(await crypto.subtle.digest("SHA-256", toArrayBuffer(clientDataBytes)));
  const signedData = new Uint8Array(authDataBytes.byteLength + clientDataHash.byteLength);
  signedData.set(authDataBytes, 0);
  signedData.set(clientDataHash, authDataBytes.byteLength);

  const signatureBytes = fromBase64Url(input.signature);
  const spkiBytes = fromBase64Url(input.credential.publicKeySpki);

  let verified = false;
  if (input.credential.algorithm === WEBAUTHN_ALG_ES256) {
    const publicKey = await crypto.subtle.importKey(
      "spki",
      toArrayBuffer(spkiBytes),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const ieeeSignature = derEcdsaSignatureToP1363(signatureBytes, 32);
    verified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      toArrayBuffer(ieeeSignature),
      toArrayBuffer(signedData),
    );
  } else if (input.credential.algorithm === WEBAUTHN_ALG_RS256) {
    const publicKey = await crypto.subtle.importKey(
      "spki",
      toArrayBuffer(spkiBytes),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    verified = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      publicKey,
      toArrayBuffer(signatureBytes),
      toArrayBuffer(signedData),
    );
  } else {
    throw new Error(`Unsupported WebAuthn algorithm '${input.credential.algorithm}'.`);
  }

  if (!verified) {
    throw new Error("WebAuthn cryptographic signature verification failed.");
  }

  return { signCount: incomingSignCount };
}

/** Issue an HMAC-SHA-256 signed vault biometric unlock cookie value valid for `ttlMs`. */
export async function createVaultUnlockToken(options: {
  signingSecret: string;
  credentialId: string;
  nowMs?: number;
  ttlMs?: number;
}): Promise<{ token: string; expiresAt: string; expiresAtMs: number }> {
  const nowMs = options.nowMs ?? Date.now();
  const expiresAtMs = nowMs + (options.ttlMs ?? VAULT_UNLOCK_TTL_MS);
  const payload = `v1.${expiresAtMs}.${options.credentialId}`;
  const mac = await hmacSha256Base64Url(options.signingSecret, `oomol-vault-unlock:${payload}`);
  return {
    token: `${payload}.${mac}`,
    expiresAt: new Date(expiresAtMs).toISOString(),
    expiresAtMs,
  };
}

/** Verify a vault biometric unlock cookie value (signature + expiration). */
export async function verifyVaultUnlockToken(
  token: string | undefined,
  signingSecret: string,
  nowMs: number = Date.now(),
): Promise<{ valid: true; credentialId: string; expiresAt: string } | { valid: false }> {
  if (!token) {
    return { valid: false };
  }
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    return { valid: false };
  }
  const expiresAtMs = Number(parts[1]);
  const credentialId = parts[2];
  const providedMac = parts[3];
  if (!Number.isFinite(expiresAtMs) || !credentialId || !providedMac || expiresAtMs <= nowMs) {
    return { valid: false };
  }
  const payload = `v1.${parts[1]}.${credentialId}`;
  const expectedMac = await hmacSha256Base64Url(signingSecret, `oomol-vault-unlock:${payload}`);
  if (!constantTimeEqual(providedMac, expectedMac)) {
    return { valid: false };
  }
  return {
    valid: true,
    credentialId,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

/** Convert an ASN.1 DER-encoded ECDSA signature to fixed-width IEEE P1363 `r || s` bytes for Web Crypto. */
export function derEcdsaSignatureToP1363(der: Uint8Array, coordinateSize: number): Uint8Array {
  if (der.byteLength === coordinateSize * 2) {
    return der;
  }
  let offset = 0;
  if (der[offset++] !== 0x30) {
    throw new Error("Invalid DER ECDSA signature: expected SEQUENCE.");
  }
  let seqLen = der[offset++]!;
  if (seqLen & 0x80) {
    const lenBytes = seqLen & 0x7f;
    seqLen = 0;
    for (let i = 0; i < lenBytes; i += 1) {
      seqLen = (seqLen << 8) | der[offset++]!;
    }
  }
  if (offset + seqLen > der.byteLength) {
    throw new Error("Invalid DER ECDSA signature length.");
  }

  const readInt = (): Uint8Array => {
    if (der[offset++] !== 0x02) {
      throw new Error("Invalid DER ECDSA signature: expected INTEGER.");
    }
    const len = der[offset++]!;
    const slice = der.subarray(offset, offset + len);
    offset += len;
    let start = 0;
    while (start < slice.byteLength - 1 && slice[start] === 0x00) {
      start += 1;
    }
    const trimmed = slice.subarray(start);
    if (trimmed.byteLength > coordinateSize) {
      throw new Error("Invalid DER ECDSA integer coordinate width.");
    }
    const out = new Uint8Array(coordinateSize);
    out.set(trimmed, coordinateSize - trimmed.byteLength);
    return out;
  };

  const r = readInt();
  const s = readInt();
  const result = new Uint8Array(coordinateSize * 2);
  result.set(r, 0);
  result.set(s, coordinateSize);
  return result;
}

/** Encode a COSE key map (ES256 P-256 or RS256) into canonical SPKI DER base64url using Web Crypto. */
async function cosePublicKeyToSpki(cose: Map<unknown, unknown>): Promise<{ publicKeySpki: string; algorithm: number }> {
  const kty = cose.get(1);
  const alg = cose.get(3);

  if (kty === 2 && alg === WEBAUTHN_ALG_ES256) {
    const crv = cose.get(-1);
    const x = cose.get(-2);
    const y = cose.get(-3);
    if (crv !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array)) {
      throw new Error("Unsupported or malformed ES256 COSE public key.");
    }
    const key = await crypto.subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        x: toBase64Url(x),
        y: toBase64Url(y),
      },
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["verify"],
    );
    const spki = await crypto.subtle.exportKey("spki", key);
    return { publicKeySpki: toBase64Url(new Uint8Array(spki)), algorithm: WEBAUTHN_ALG_ES256 };
  }

  if (kty === 3 && alg === WEBAUTHN_ALG_RS256) {
    const n = cose.get(-1);
    const e = cose.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array)) {
      throw new Error("Unsupported or malformed RS256 COSE public key.");
    }
    const key = await crypto.subtle.importKey(
      "jwk",
      {
        kty: "RSA",
        n: toBase64Url(n),
        e: toBase64Url(e),
      },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      true,
      ["verify"],
    );
    const spki = await crypto.subtle.exportKey("spki", key);
    return { publicKeySpki: toBase64Url(new Uint8Array(spki)), algorithm: WEBAUTHN_ALG_RS256 };
  }

  throw new Error(`Unsupported WebAuthn COSE key type/algorithm (kty=${String(kty)}, alg=${String(alg)}).`);
}

/** Minimal RFC 8949 CBOR decoder supporting WebAuthn attestationObject & COSE key maps. */
export function decodeCbor(bytes: Uint8Array, startOffset = 0): { value: unknown; nextOffset: number } {
  let offset = startOffset;

  const readUint = (additional: number): number => {
    if (additional < 24) return additional;
    if (additional === 24) return bytes[offset++]!;
    if (additional === 25) {
      const val = (bytes[offset]! << 8) | bytes[offset + 1]!;
      offset += 2;
      return val;
    }
    if (additional === 26) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
      offset += 4;
      return view.getUint32(0, false);
    }
    if (additional === 27) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
      offset += 8;
      return Number(view.getBigUint64(0, false));
    }
    throw new Error(`Unsupported CBOR length encoding: ${additional}`);
  };

  const decodeItem = (): unknown => {
    if (offset >= bytes.byteLength) {
      throw new Error("Unexpected end of CBOR payload.");
    }
    const initial = bytes[offset++]!;
    const major = initial >> 5;
    const additional = initial & 0x1f;

    if (major === 0) {
      return readUint(additional);
    }
    if (major === 1) {
      return -1 - readUint(additional);
    }
    if (major === 2) {
      const len = readUint(additional);
      const slice = bytes.subarray(offset, offset + len);
      offset += len;
      return new Uint8Array(slice);
    }
    if (major === 3) {
      const len = readUint(additional);
      const slice = bytes.subarray(offset, offset + len);
      offset += len;
      return new TextDecoder().decode(slice);
    }
    if (major === 4) {
      const len = readUint(additional);
      const arr: unknown[] = [];
      for (let i = 0; i < len; i += 1) {
        arr.push(decodeItem());
      }
      return arr;
    }
    if (major === 5) {
      const len = readUint(additional);
      const map = new Map<unknown, unknown>();
      for (let i = 0; i < len; i += 1) {
        const key = decodeItem();
        const val = decodeItem();
        map.set(key, val);
      }
      return map;
    }
    if (major === 7) {
      if (additional === 20) return false;
      if (additional === 21) return true;
      if (additional === 22) return null;
      if (additional === 23) return undefined;
    }
    throw new Error(`Unsupported CBOR major type ${major} (additional=${additional}).`);
  };

  const value = decodeItem();
  return { value, nextOffset: offset };
}

function parseClientDataJson(bytes: Uint8Array): { type: string; challenge: string; origin: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("WebAuthn clientDataJSON is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("WebAuthn clientDataJSON must be an object.");
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.type !== "string" || typeof obj.challenge !== "string" || typeof obj.origin !== "string") {
    throw new Error("WebAuthn clientDataJSON is missing required fields.");
  }
  return { type: obj.type, challenge: obj.challenge, origin: obj.origin };
}

async function assertRpIdHash(actualHash: Uint8Array, rpId: string): Promise<void> {
  const expected = new Uint8Array(await crypto.subtle.digest("SHA-256", toArrayBuffer(new TextEncoder().encode(rpId))));
  if (!constantTimeEqual(toBase64Url(actualHash), toBase64Url(expected))) {
    throw new Error(`WebAuthn rpIdHash mismatch for '${rpId}'.`);
  }
}

async function hmacSha256Base64Url(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(new TextEncoder().encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, toArrayBuffer(new TextEncoder().encode(message)));
  return toBase64Url(new Uint8Array(sig));
}

export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64url");
}

export function fromBase64Url(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, "base64url"));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}
