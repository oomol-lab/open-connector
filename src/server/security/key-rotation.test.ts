import { describe, expect, it } from "vitest";
import { AesGcmSecretCodec } from "../secrets/secret-codec.ts";
import {
  createSyntheticPlaintext,
  isSyntheticPlaintext,
  reencryptCiphertexts,
  rotateDatabaseEncryption,
} from "./key-rotation.ts";

describe("key rotation synthetics", () => {
  it("creates unique synthetic plaintexts that never look like real credentials", async () => {
    const first = createSyntheticPlaintext("probe");
    const second = createSyntheticPlaintext("probe");
    expect(first).not.toBe(second);
    expect(isSyntheticPlaintext(first)).toBe(true);
    expect(isSyntheticPlaintext('{"apiKey":"real-secret"}')).toBe(false);
    const codec = new AesGcmSecretCodec("rotation-test-key");
    const stored = await codec.encode(first);
    expect(stored).not.toContain(first);
    await expect(codec.decode(stored)).resolves.toBe(first);
  });
});

describe("key rotation re-encrypt", () => {
  it("re-encrypts ciphertexts so the old key still decrypts originals and the new key decrypts rotated copies", async () => {
    const current = new AesGcmSecretCodec("old-rotation-key");
    const next = new AesGcmSecretCodec("new-rotation-key");
    const plaintexts = [createSyntheticPlaintext("a"), createSyntheticPlaintext("b")];
    const originals = await Promise.all(plaintexts.map((text) => current.encode(text)));
    const rotated = await reencryptCiphertexts(current, next, originals);
    expect(rotated).toHaveLength(2);
    for (const [index, text] of plaintexts.entries()) {
      await expect(current.decode(originals[index]!)).resolves.toBe(text);
      await expect(next.decode(rotated[index]!)).resolves.toBe(text);
    }
    expect(rotated[0]).not.toBe(originals[0]);
  });
});

describe("key rotation database flow", () => {
  it("rotates through synthetics, keeps old ciphertexts decryptable, proves new writes use the new key, and cleans up", async () => {
    const current = new AesGcmSecretCodec("db-old-key");
    const next = new AesGcmSecretCodec("db-new-key");
    let rotated = false;
    const database = {
      async rotateSecretCodec(codec: unknown): Promise<void> {
        expect(codec).toBe(next);
        rotated = true;
      },
    };
    const report = await rotateDatabaseEncryption({ database, current, next, syntheticCount: 2 });
    expect(rotated).toBe(true);
    expect(report.syntheticChecks).toBeGreaterThan(0);
    expect(report.oldCiphertextsDecryptable).toBe(true);
    expect(report.newWritesUseNewKey).toBe(true);
    expect(report.pendingSynthetics).toBe(0);
  });
});

describe("key rotation against sqlite storage", () => {
  it("keeps stored connections readable after rotation while old ciphertexts stay decryptable", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { SqliteRuntimeDatabase } = await import("../storage/sqlite/runtime-store.ts");
    const directory = await mkdtemp(join(tmpdir(), "key-rotation-"));
    const path = join(directory, "runtime.db");
    const current = new AesGcmSecretCodec("sqlite-old-key");
    const next = new AesGcmSecretCodec("sqlite-new-key");
    const database = new SqliteRuntimeDatabase(path, { secretCodec: current });
    try {
      await database.connectionStore.set("github", "work", {
        authType: "api_key",
        apiKey: "github-token",
        values: {},
        profile: { accountId: "github:octocat", displayName: "octocat", grantedScopes: [] },
        metadata: {},
      });
      const report = await rotateDatabaseEncryption({ database, current, next, syntheticCount: 1 });
      expect(report.oldCiphertextsDecryptable).toBe(true);
      expect(report.newWritesUseNewKey).toBe(true);
      expect(report.pendingSynthetics).toBe(0);
    } finally {
      database.close();
    }
    const reopened = new SqliteRuntimeDatabase(path, { secretCodec: next });
    try {
      const stored = await reopened.connectionStore.list();
      expect(stored).toHaveLength(1);
    } finally {
      reopened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
