import type { VaultScope, VaultUpstreamProviderKind } from "./vault-types.ts";

import { Buffer } from "node:buffer";

const envelopePrefix = "vault:v1:";
const pbkdf2Salt = "oomol-connect-vault-key-v1";
const pbkdf2Iterations = 100_000;
const ivByteLength = 12;

/**
 * Authenticated AES-256-GCM encryption for the built-in Cloudflare Vault and upstream adapter credentials.
 * Uses Web Crypto (`crypto.subtle`) so Cloudflare Workers, Node.js, and Bun share one identical format,
 * with a fresh random 12-byte IV per write and mandatory AAD binding to prevent cross-scope tampering.
 */
export class VaultCrypto {
  private readonly key: CryptoKey;

  private constructor(key: CryptoKey) {
    this.key = key;
  }

  static async create(masterKey: string): Promise<VaultCrypto> {
    if (!masterKey.trim()) {
      throw new Error("Vault encryption master key must not be empty.");
    }

    const material = await crypto.subtle.importKey("raw", utf8Bytes(masterKey), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: utf8Bytes(pbkdf2Salt),
        iterations: pbkdf2Iterations,
        hash: "SHA-256",
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    return new VaultCrypto(key);
  }

  async encrypt(plaintext: string, aad: string): Promise<string> {
    if (!aad) {
      throw new Error("Vault encryption requires non-empty authenticated additional data.");
    }

    const iv = crypto.getRandomValues(new Uint8Array(ivByteLength));
    const encrypted = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        additionalData: utf8Bytes(aad),
      },
      this.key,
      utf8Bytes(plaintext),
    );
    return `${envelopePrefix}${toBase64Url(iv)}.${toBase64Url(encrypted)}`;
  }

  async decrypt(envelope: string, aad: string): Promise<string> {
    if (!aad) {
      throw new Error("Vault decryption requires non-empty authenticated additional data.");
    }
    if (!envelope.startsWith(envelopePrefix)) {
      throw new Error("Vault ciphertext envelope is malformed.");
    }

    const parts = envelope.slice(envelopePrefix.length).split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error("Vault ciphertext envelope is malformed.");
    }

    const ivBytes = Buffer.from(parts[0], "base64url");
    if (ivBytes.byteLength !== ivByteLength) {
      throw new Error("Vault ciphertext IV length is invalid.");
    }

    const cipherBytes = Buffer.from(parts[1], "base64url");
    const decrypted = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(ivBytes),
        additionalData: utf8Bytes(aad),
      },
      this.key,
      toArrayBuffer(cipherBytes),
    );
    return new TextDecoder().decode(decrypted);
  }
}

/**
 * Canonical AAD binding a secret ciphertext to its exact scope, folder, and key name.
 * Root keys (`folder === ""`) keep the `vault:v1:secret:<scope>:<name>` format for backwards compatibility.
 */
export function buildSecretAad(scope: VaultScope, name: string, folder = ""): string {
  return folder ? `vault:v1:secret:${scope}:${folder}:${name}` : `vault:v1:secret:${scope}:${name}`;
}

/** Canonical AAD binding an upstream provider config ciphertext to its exact scope and provider. */
export function buildUpstreamAad(scope: VaultScope, provider: VaultUpstreamProviderKind): string {
  return `vault:v1:upstream:${scope}:${provider}`;
}

function utf8Bytes(value: string): ArrayBuffer {
  return toArrayBuffer(new TextEncoder().encode(value));
}

function toBase64Url(value: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return Buffer.from(bytes).toString("base64url");
}

function toArrayBuffer(value: ArrayBufferView): ArrayBuffer {
  const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(bytes).buffer;
}
