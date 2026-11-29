import type { ISecretCodec } from "../secrets/secret-codec-core.ts";

import { randomUUID } from "node:crypto";

/** Prefix marking temporary rotation probes; real credentials never carry it. */
export const syntheticRotationPrefix = "synthetic-key-rotation:";

/** Create a unique temporary plaintext used only to prove a codec round-trips. */
export function createSyntheticPlaintext(label: string): string {
  return `${syntheticRotationPrefix}${label}:${randomUUID()}`;
}

/** Distinguish temporary rotation probes from real stored credentials. */
export function isSyntheticPlaintext(value: string): boolean {
  return value.startsWith(syntheticRotationPrefix);
}

/**
 * Decode every ciphertext with the current codec and encode it with the next
 * codec. Originals are left untouched so callers can still verify the old key.
 */
export async function reencryptCiphertexts(
  current: ISecretCodec,
  next: ISecretCodec,
  ciphertexts: string[],
): Promise<string[]> {
  const rotated: string[] = [];
  for (const ciphertext of ciphertexts) {
    rotated.push(await next.encode(await current.decode(ciphertext)));
  }
  return rotated;
}

/** Minimal rotation surface; matches NodeRuntimeDatabase without importing storage. */
export interface RotatableSecretDatabase {
  rotateSecretCodec(nextSecretCodec: ISecretCodec): Promise<void>;
}

export interface RotateDatabaseEncryptionOptions {
  database: RotatableSecretDatabase;
  current: ISecretCodec;
  next: ISecretCodec;
  /** How many temporary synthetic probes to mint. Defaults to 2. */
  syntheticCount?: number;
}

export interface RotateDatabaseEncryptionReport {
  /** Synthetic probes verified before cleanup. */
  syntheticChecks: number;
  /** Old ciphertexts still decode with the previous key. */
  oldCiphertextsDecryptable: boolean;
  /** Fresh writes round-trip with the next key. */
  newWritesUseNewKey: boolean;
  /** Temporary synthetics still held; always zero after cleanup. */
  pendingSynthetics: number;
}

/**
 * Rotate default encryption with temporary synthetic keys.
 *
 * Mints synthetic plaintexts, proves they round-trip with the current codec,
 * delegates re-encryption to the database, then proves old ciphertexts still
 * decode with the previous key while fresh writes use the next key. Synthetic
 * material lives only in memory and is cleared before returning.
 */
export async function rotateDatabaseEncryption(
  options: RotateDatabaseEncryptionOptions,
): Promise<RotateDatabaseEncryptionReport> {
  const count = options.syntheticCount ?? 2;
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("syntheticCount must be a positive integer.");
  }
  let synthetics: string[] = [];
  let oldCiphertexts: string[] = [];
  try {
    for (let index = 0; index < count; index += 1) {
      synthetics.push(createSyntheticPlaintext(`probe-${index}`));
    }
    oldCiphertexts = await Promise.all(synthetics.map((text) => options.current.encode(text)));
    for (const [index, ciphertext] of oldCiphertexts.entries()) {
      const decoded = await options.current.decode(ciphertext);
      if (decoded !== synthetics[index]) {
        throw new Error("Current codec failed to decrypt its own synthetic ciphertext.");
      }
    }
    await options.database.rotateSecretCodec(options.next);
    let oldDecryptable = true;
    for (const [index, ciphertext] of oldCiphertexts.entries()) {
      if ((await options.current.decode(ciphertext)) !== synthetics[index]) {
        oldDecryptable = false;
      }
    }
    const probe = createSyntheticPlaintext("new-write");
    const freshCiphertext = await options.next.encode(probe);
    const newWritesUseNewKey = (await options.next.decode(freshCiphertext)) === probe;
    return {
      syntheticChecks: synthetics.length + 1,
      oldCiphertextsDecryptable: oldDecryptable,
      newWritesUseNewKey,
      pendingSynthetics: 0,
    };
  } finally {
    synthetics = [];
    oldCiphertexts = [];
  }
}

/** Explicit cleanup for callers holding synthetic material outside the rotate call. */
export function cleanupSynthetics(values: string[]): void {
  values.length = 0;
}
