import { describe, expect, it } from "vitest";
import { buildSecretAad, buildUpstreamAad, VaultCrypto } from "./vault-crypto.ts";
import { computeSecretHint, isValidVaultKeyName, matchesVaultFolder, parseVaultFolder } from "./vault-types.ts";

describe("VaultCrypto (AES-256-GCM + AAD)", () => {
  it("round-trips secrets with unique 12-byte random IVs per write", async () => {
    const crypto = await VaultCrypto.create("vault-master-key-test-0123456789");
    const aad = buildSecretAad("personal", "OPENAI_API_KEY");
    const plaintext = "sk-proj-super-secret-value-你好-🔐";

    const first = await crypto.encrypt(plaintext, aad);
    const second = await crypto.encrypt(plaintext, aad);

    expect(first).not.toBe(second);
    expect(first.startsWith("vault:v1:")).toBe(true);
    expect(second.startsWith("vault:v1:")).toBe(true);
    expect(first).not.toContain(plaintext);

    const firstIvBase64 = first.slice("vault:v1:".length).split(".")[0]!;
    const secondIvBase64 = second.slice("vault:v1:".length).split(".")[0]!;
    expect(Buffer.from(firstIvBase64, "base64url").byteLength).toBe(12);
    expect(Buffer.from(secondIvBase64, "base64url").byteLength).toBe(12);
    expect(firstIvBase64).not.toBe(secondIvBase64);

    expect(await crypto.decrypt(first, aad)).toBe(plaintext);
    expect(await crypto.decrypt(second, aad)).toBe(plaintext);
  });

  it("rejects decryption when scope or key name AAD is tampered with", async () => {
    const crypto = await VaultCrypto.create("vault-master-key-test-0123456789");
    const workAad = buildSecretAad("work", "STRIPE_LIVE_KEY");
    const ciphertext = await crypto.encrypt("sk_live_very_secret_9999", workAad);

    // Swapping scope from work -> personal must fail authenticated tag verification.
    await expect(crypto.decrypt(ciphertext, buildSecretAad("personal", "STRIPE_LIVE_KEY"))).rejects.toThrow();

    // Renaming key within the same scope must also fail.
    await expect(crypto.decrypt(ciphertext, buildSecretAad("work", "OTHER_KEY"))).rejects.toThrow();

    // Upstream AAD cannot be replayed across scopes or providers.
    const upstreamCipher = await crypto.encrypt(
      JSON.stringify({ serviceToken: "dp.st.work.token" }),
      buildUpstreamAad("work", "doppler"),
    );
    await expect(crypto.decrypt(upstreamCipher, buildUpstreamAad("personal", "doppler"))).rejects.toThrow();
    await expect(crypto.decrypt(upstreamCipher, buildUpstreamAad("work", "infisical"))).rejects.toThrow();
  });

  it("rejects tampered ciphertext bytes, wrong master keys, and malformed envelopes", async () => {
    const cryptoA = await VaultCrypto.create("master-key-alpha");
    const cryptoB = await VaultCrypto.create("master-key-beta");
    const aad = buildSecretAad("work", "DB_PASSWORD");
    const ciphertext = await cryptoA.encrypt("correct-horse-battery-staple", aad);

    await expect(cryptoB.decrypt(ciphertext, aad)).rejects.toThrow();

    const [ivPart, dataPart] = ciphertext.slice("vault:v1:".length).split(".");
    const tamperedBytes = Buffer.from(dataPart!, "base64url");
    tamperedBytes[0] = tamperedBytes[0]! ^ 0xff;
    const tamperedEnvelope = `vault:v1:${ivPart}.${tamperedBytes.toString("base64url")}`;
    await expect(cryptoA.decrypt(tamperedEnvelope, aad)).rejects.toThrow();

    await expect(cryptoA.decrypt("not-a-vault-envelope", aad)).rejects.toThrow();
    await expect(cryptoA.decrypt("vault:v1:short.payload", aad)).rejects.toThrow();
  });

  it("computes safe masked hints and validates key names", () => {
    expect(computeSecretHint("sk-live-1234567890abcd")).toBe("••••abcd");
    expect(computeSecretHint("short7!")).toBe("••••");
    expect(computeSecretHint("a")).toBe("••••");

    expect(isValidVaultKeyName("OPENAI_API_KEY")).toBe(true);
    expect(isValidVaultKeyName("db/primary:url-1")).toBe(true);
    expect(isValidVaultKeyName("")).toBe(false);
    expect(isValidVaultKeyName("..")).toBe(false);
    expect(isValidVaultKeyName("has space")).toBe(false);
    expect(isValidVaultKeyName("-starts-with-dash")).toBe(false);
  });

  it("normalizes nested folder paths and rejects traversal or invalid segments", () => {
    expect(parseVaultFolder(undefined)).toBe("");
    expect(parseVaultFolder("")).toBe("");
    expect(parseVaultFolder("/finance/pft/")).toBe("finance/pft");
    expect(parseVaultFolder("cloud//cloudflare")).toBe("cloud/cloudflare");
    expect(parseVaultFolder("a/b/c/d/e/f")).toBe("a/b/c/d/e/f");

    expect(parseVaultFolder("../escape")).toBeUndefined();
    expect(parseVaultFolder("finance/../work")).toBeUndefined();
    expect(parseVaultFolder("finance/has space")).toBeUndefined();
    expect(parseVaultFolder("a/b/c/d/e/f/g")).toBeUndefined();

    expect(matchesVaultFolder("finance/pft", "")).toBe(true);
    expect(matchesVaultFolder("finance/pft", "finance")).toBe(true);
    expect(matchesVaultFolder("finance/pft", "finance/pft")).toBe(true);
    expect(matchesVaultFolder("finance_other", "finance")).toBe(false);
    expect(matchesVaultFolder("cloud/cloudflare", "finance")).toBe(false);
  });
});
