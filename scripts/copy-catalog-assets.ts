import type { CloudflareRegistry } from "./generate-provider-registry.ts";

import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assertKnownProviders, providerAllowlistVariable, readProviderAllowlist } from "./provider-allowlist.ts";

export const defaultCatalogChunkBytes = 4 * 1024 * 1024;

export interface CopyCatalogAssetsOptions {
  sourceDir: string;
  targetDir: string;
  maxChunkBytes?: number;
  /**
   * Provider ids to copy, from `OPENCONNECTOR_PROVIDERS`; `undefined` copies every provider. Custom providers are
   * not catalog files: `createCloudflareWorker({ customProviders })` merges them into the catalog when it loads.
   */
  providers?: readonly string[] | undefined;
}

export interface CatalogAssetIndex {
  version: 2;
  providerCount: number;
  chunks: string[];
  chunkCounts: number[];
  summaryChunks: string[];
}

/** Copy generated provider definitions into deterministic, size-bounded static asset chunks. */
export async function copyCatalogAssets(options: CopyCatalogAssetsOptions): Promise<CatalogAssetIndex> {
  const maxChunkBytes = options.maxChunkBytes ?? defaultCatalogChunkBytes;
  if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes < 4) {
    throw new Error("Catalog chunk size must be a safe integer of at least 4 bytes");
  }

  const entries = selectProviderEntries(
    (await readdir(options.sourceDir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    options.providers,
  );
  const providers = await Promise.all(
    entries.map(async (entry) => {
      const content = await readFile(join(options.sourceDir, entry.name), "utf8");
      try {
        const parsed = JSON.parse(content) as unknown;
        return {
          filename: entry.name,
          parsed,
          json: JSON.stringify(parsed),
        };
      } catch (cause) {
        throw new Error(`Failed to parse catalog provider file: ${entry.name}`, { cause });
      }
    }),
  );
  const packedChunks = createIndexedChunks(providers, maxChunkBytes);
  const summaryEntries: SerializedProvider[] = providers.map((provider) => ({
    filename: provider.filename,
    json: JSON.stringify(stripActionSchemas(provider.parsed)),
  }));
  const summaryChunks = createChunks(summaryEntries, maxChunkBytes);

  await rm(options.targetDir, { recursive: true, force: true });
  await mkdir(options.targetDir, { recursive: true });

  const chunkNames = packedChunks.chunks.map((_, index) => `apps-${index.toString().padStart(4, "0")}.json`);
  const summaryChunkNames = summaryChunks.map((_, index) => `summary-${index.toString().padStart(4, "0")}.json`);
  const index: CatalogAssetIndex = {
    version: 2,
    providerCount: providers.length,
    chunks: chunkNames,
    chunkCounts: packedChunks.chunkCounts,
    summaryChunks: summaryChunkNames,
  };

  await Promise.all([
    writeFile(join(options.targetDir, "index.json"), `${JSON.stringify(index)}\n`),
    ...packedChunks.chunks.map((chunk, index) => writeFile(join(options.targetDir, chunkNames[index]!), chunk)),
    ...summaryChunks.map((chunk, index) => writeFile(join(options.targetDir, summaryChunkNames[index]!), chunk)),
  ]);

  return index;
}

/**
 * Keep the catalog files of the allowlisted providers. The Worker marks only providers in its registry as executable,
 * so files of the other providers would be dead weight in its catalog.
 */
function selectProviderEntries<T extends { name: string }>(
  entries: T[],
  providers: readonly string[] | undefined,
): T[] {
  if (!providers) {
    return entries;
  }

  assertKnownProviders(
    providers,
    entries.map((entry) => providerService(entry.name)),
  );
  const selected = new Set(providers);
  return entries.filter((entry) => selected.has(providerService(entry.name)));
}

function providerService(filename: string): string {
  return filename.slice(0, -".json".length);
}

interface SerializedProvider {
  filename: string;
  json: string;
}

interface IndexedChunks {
  chunks: string[];
  chunkCounts: number[];
}

function createIndexedChunks(providers: SerializedProvider[], maxChunkBytes: number): IndexedChunks {
  const chunks: string[] = [];
  const chunkCounts: number[] = [];
  let entries: string[] = [];
  let chunkBytes = 3; // Opening and closing brackets plus the trailing newline.

  for (const provider of providers) {
    const providerBytes = Buffer.byteLength(provider.json);
    const addedBytes = providerBytes + (entries.length === 0 ? 0 : 1);
    if (providerBytes + 3 > maxChunkBytes) {
      throw new Error(
        `Catalog provider ${provider.filename} requires ${providerBytes + 3} bytes, exceeding the ${maxChunkBytes}-byte chunk limit`,
      );
    }

    if (entries.length > 0 && chunkBytes + addedBytes > maxChunkBytes) {
      chunks.push(`[${entries.join(",")}]\n`);
      chunkCounts.push(entries.length);
      entries = [];
      chunkBytes = 3;
    }

    chunkBytes += providerBytes + (entries.length === 0 ? 0 : 1);
    entries.push(provider.json);
  }

  if (entries.length > 0) {
    chunks.push(`[${entries.join(",")}]\n`);
    chunkCounts.push(entries.length);
  }

  return { chunks, chunkCounts };
}

function createChunks(providers: SerializedProvider[], maxChunkBytes: number): string[] {
  return createIndexedChunks(providers, maxChunkBytes).chunks;
}

function stripActionSchemas(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const provider = value as Record<string, unknown>;
  if (!Array.isArray(provider.actions)) {
    return provider;
  }
  return {
    ...provider,
    actions: provider.actions.map((action) => {
      if (typeof action !== "object" || action === null || Array.isArray(action)) {
        return action;
      }
      const { inputSchema: _input, outputSchema: _output, ...metadata } = action as Record<string, unknown>;
      return metadata;
    }),
  };
}

if (import.meta.main) {
  const sourceDir = join(process.cwd(), "catalog/apps");
  const targetDir = join(process.cwd(), "dist/web/catalog");
  const providers = readProviderAllowlist();
  if (providers) {
    const registryUrl = pathToFileURL(join(process.cwd(), "src/providers/registry.cloudflare.generated.ts"));
    const { executorModules, excludedServices }: CloudflareRegistry = await import(registryUrl.href);
    const unavailable = providers.filter((id) => !Object.hasOwn(executorModules, id));
    if (unavailable.length > 0) {
      assertKnownProviders(unavailable, [...Object.keys(executorModules), ...excludedServices]);
      throw new Error(
        `${providerAllowlistVariable} lists providers excluded from the generated Cloudflare Workers registry: ${unavailable.join(", ")}. Regenerate it with the same Workers-capable providers before copying assets.`,
      );
    }
  }
  const index = await copyCatalogAssets({ sourceDir, targetDir, providers });
  console.log(`Copied ${index.providerCount} catalog apps into ${index.chunks.length} static asset chunks.`);
}
