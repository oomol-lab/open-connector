import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { logger } from "../src/server/logger.ts";
import { AesGcmSecretCodec } from "../src/server/secrets/secret-codec.ts";
import { rotateDatabaseEncryption } from "../src/server/security/key-rotation.ts";
import { createNodeRuntimeDatabase } from "../src/server/storage/node-runtime-database.ts";

const { values: options } = parseArgs({
  args: process.argv.slice(2),
  options: {
    "data-dir": { type: "string" },
    "synthetic-count": { type: "string" },
    help: { type: "boolean" },
  },
  strict: true,
});

if (options.help) {
  printUsageAndExit(0);
}

const currentKey = process.env.OOMOL_CONNECT_ENCRYPTION_KEY?.trim();
const nextKey = process.env.OOMOL_CONNECT_NEW_ENCRYPTION_KEY?.trim();
if (!currentKey) {
  console.error("OOMOL_CONNECT_ENCRYPTION_KEY is required (current default-encryption key).");
  printUsageAndExit(1);
}
if (!nextKey) {
  console.error("OOMOL_CONNECT_NEW_ENCRYPTION_KEY is required (next default-encryption key).");
  printUsageAndExit(1);
}
if (currentKey === nextKey) {
  console.error("Current and next encryption keys must differ.");
  process.exit(1);
}

const syntheticCount = readSyntheticCount(options["synthetic-count"]);
const databaseUrl = process.env.OOMOL_CONNECT_DATABASE_URL?.trim();
const dataDir = resolve(options["data-dir"] ?? process.env.OOMOL_CONNECT_DATA_DIR ?? join(process.cwd(), "data"));

const current = new AesGcmSecretCodec(currentKey!);
const next = new AesGcmSecretCodec(nextKey!);

if (!databaseUrl) {
  await mkdir(dataDir, { recursive: true });
}
const database = databaseUrl
  ? await createNodeRuntimeDatabase({
      backend: "postgresql",
      connectionString: databaseUrl,
      secretCodec: current,
      poolMax: readPositiveIntegerEnv("OOMOL_CONNECT_DATABASE_POOL_MAX", 10),
      connectionTimeoutMs: readPositiveIntegerEnv("OOMOL_CONNECT_DATABASE_CONNECT_TIMEOUT_MS", 10_000),
    })
  : await createNodeRuntimeDatabase({ backend: "sqlite", path: join(dataDir, "connect.sqlite"), secretCodec: current });

const target = databaseUrl ? "the PostgreSQL runtime database" : join(dataDir, "connect.sqlite");
try {
  const report = await rotateDatabaseEncryption({ database, current, next, syntheticCount });
  if (!report.oldCiphertextsDecryptable || !report.newWritesUseNewKey) {
    throw new Error("Key rotation verification failed; re-encryption was rolled back by the database.");
  }
  logger.info(
    { syntheticChecks: report.syntheticChecks, pendingSynthetics: report.pendingSynthetics },
    `Rotated default encryption in ${target}.`,
  );
  console.log(
    JSON.stringify({
      target,
      syntheticChecks: report.syntheticChecks,
      oldCiphertextsDecryptable: report.oldCiphertextsDecryptable,
      newWritesUseNewKey: report.newWritesUseNewKey,
      pendingSynthetics: report.pendingSynthetics,
    }),
  );
} finally {
  await database.close();
}

function readSyntheticCount(raw: string | undefined): number {
  if (raw === undefined) {
    return 2;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error("--synthetic-count must be a positive integer.");
  }
  return parsed;
}

function readPositiveIntegerEnv(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function printUsageAndExit(code: number): never {
  console.error(`Usage:
  OOMOL_CONNECT_ENCRYPTION_KEY=<current> OOMOL_CONNECT_NEW_ENCRYPTION_KEY=<next> node scripts/rotate-keys.ts [--data-dir ./data] [--synthetic-count 2]

Rotates default-encryption keys with temporary synthetic probes: verifies old
ciphertexts stay decryptable, proves new writes use the new key, then cleans up
synthetics. Keys are read only from the environment and never written to disk.
Set OOMOL_CONNECT_DATABASE_URL to rotate a PostgreSQL runtime database.`);
  process.exit(code);
}
