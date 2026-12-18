import type { CatalogProviderMetadata, CatalogStore, ExecutableActionOptions } from "../../catalog-store.ts";
import type { ActionDefinition, ProviderDefinition } from "../../core/types.ts";
import type { AssetsBinding } from "./cloudflare-bindings.ts";

import {
  createCatalogFromMetadata,
  createCatalogStore,
  mergeCustomProviders,
  resolveExecutableActionIds,
} from "../../catalog-store.ts";

const catalogIndexPath = "/catalog/index.json";
const chunkNamePattern = /^apps-\d{4}\.json$/;
const summaryChunkNamePattern = /^summary-\d{4}\.json$/;
const jsonContentTypePattern = /^application\/(?:[\w.+-]+\+)?json$/i;
const defaultAssetSchemaCacheChunks = 4;

interface CatalogAssetIndexV1 {
  version: 1;
  providerCount: number;
  chunks: string[];
}

interface CatalogAssetIndexV2 {
  version: 2;
  providerCount: number;
  chunks: string[];
  chunkCounts: number[];
  summaryChunks: string[];
}

type CatalogAssetIndex = CatalogAssetIndexV1 | CatalogAssetIndexV2;

export async function loadCatalogFromAssets(
  assets: AssetsBinding,
  options: ExecutableActionOptions & { customProviders?: readonly ProviderDefinition[] } = {},
): Promise<CatalogStore> {
  const index = parseCatalogIndex(await readJsonAsset(assets, catalogIndexPath), catalogIndexPath);
  if (index.version === 2) {
    return await loadLazyCatalogFromAssets(assets, index, options);
  }
  const chunks = await Promise.all(index.chunks.map((chunk) => requireProviderArrayAsset(assets, `/catalog/${chunk}`)));
  const providers = chunks.flat();
  if (providers.length !== index.providerCount) {
    throw new Error(
      `Cloudflare asset catalog provider count mismatch: index declares ${index.providerCount}, loaded ${providers.length}`,
    );
  }

  return createCatalog(mergeCustomProviders(providers, options.customProviders ?? []), options);
}

/**
 * Load only schema-free metadata chunks on Worker cold start and fetch full
 * provider schema chunks from ASSETS lazily inside `getAction(id)`.
 */
async function loadLazyCatalogFromAssets(
  assets: AssetsBinding,
  index: CatalogAssetIndexV2,
  options: ExecutableActionOptions & { customProviders?: readonly ProviderDefinition[] },
): Promise<CatalogStore> {
  const summaryChunks = await Promise.all(
    index.summaryChunks.map((chunk) => requireSummaryProviderArrayAsset(assets, `/catalog/${chunk}`)),
  );
  const loadedMetadata = summaryChunks.flat();
  if (loadedMetadata.length !== index.providerCount) {
    throw new Error(
      `Cloudflare asset catalog provider count mismatch: index declares ${index.providerCount}, loaded ${loadedMetadata.length}`,
    );
  }

  const actionChunkPath = new Map<string, string>();
  const existingServices = new Set<string>();
  let chunkIndex = 0;
  let remainingInChunk = index.chunkCounts[0] ?? 0;
  for (const provider of loadedMetadata) {
    while (remainingInChunk === 0 && chunkIndex + 1 < index.chunks.length) {
      chunkIndex += 1;
      remainingInChunk = index.chunkCounts[chunkIndex] ?? 0;
    }
    const chunkPath = `/catalog/${index.chunks[chunkIndex]!}`;
    remainingInChunk -= 1;
    existingServices.add(provider.service);
    for (const action of provider.actions) {
      actionChunkPath.set(action.id, chunkPath);
    }
  }

  const customProviders = options.customProviders ?? [];
  const customActions = new Map<string, ActionDefinition>();
  const customMetadata: CatalogProviderMetadata[] = [];
  for (const provider of customProviders) {
    if (existingServices.has(provider.service)) {
      throw new Error(`Provider service already exists in the catalog: ${provider.service}`);
    }
    existingServices.add(provider.service);
    customMetadata.push({
      ...provider,
      actions: provider.actions.map(({ inputSchema: _input, outputSchema: _output, ...action }) => action),
    });
    for (const action of provider.actions) {
      customActions.set(action.id, action);
    }
  }

  const allProviders = [...loadedMetadata, ...customMetadata];
  const chunkCache = new Map<string, Promise<Map<string, ActionDefinition>>>();

  const readAction = async (id: string): Promise<ActionDefinition> => {
    const customAction = customActions.get(id);
    if (customAction) {
      return customAction;
    }
    const chunkPath = actionChunkPath.get(id);
    if (!chunkPath) {
      throw new Error(`Catalog action ${id} has no backing asset chunk`);
    }
    let pending = chunkCache.get(chunkPath);
    chunkCache.delete(chunkPath);
    if (!pending) {
      pending = requireProviderArrayAsset(assets, chunkPath).then((providers) => {
        const actions = new Map<string, ActionDefinition>();
        for (const provider of providers) {
          for (const action of provider.actions) {
            actions.set(action.id, action);
          }
        }
        return actions;
      });
      const read = pending;
      void pending.catch(() => {
        if (chunkCache.get(chunkPath) === read) chunkCache.delete(chunkPath);
      });
    }
    chunkCache.set(chunkPath, pending);
    while (chunkCache.size > defaultAssetSchemaCacheChunks) {
      chunkCache.delete(chunkCache.keys().next().value!);
    }
    const action = (await pending).get(id);
    if (!action) {
      throw new Error(`Catalog action ${id} is missing from ${chunkPath}`);
    }
    return action;
  };

  return createCatalogFromMetadata(allProviders, readAction, {
    executableActionIds: resolveExecutableActionIds(allProviders, options),
  });
}

function createCatalog(providers: ProviderDefinition[], options: ExecutableActionOptions): CatalogStore {
  return createCatalogStore(providers, {
    executableActionIds: resolveExecutableActionIds(providers, options),
  });
}

function parseCatalogIndex(value: unknown, path: string): CatalogAssetIndex {
  if (!isRecord(value)) {
    throw new Error(`Cloudflare asset catalog index must be an object: ${path}`);
  }
  const version = value.version;
  if (version !== 1 && version !== 2) {
    throw new Error(`Unsupported Cloudflare asset catalog index version: ${String(version)}`);
  }
  const keys = Object.keys(value).sort().join(",");
  if (version === 1 && keys !== "chunks,providerCount,version") {
    throw new Error("Cloudflare asset catalog index must contain only version, providerCount, and chunks");
  }
  if (version === 2 && keys !== "chunkCounts,chunks,providerCount,summaryChunks,version") {
    throw new Error(
      "Cloudflare asset catalog index must contain only version, providerCount, chunks, chunkCounts, and summaryChunks",
    );
  }
  if (
    typeof value.providerCount !== "number" ||
    !Number.isSafeInteger(value.providerCount) ||
    value.providerCount < 0
  ) {
    throw new Error("Cloudflare asset catalog index providerCount must be a non-negative safe integer");
  }
  const chunks = parseChunkList(value.chunks, chunkNamePattern, "chunks");
  if (version === 1) {
    return {
      version: 1,
      providerCount: value.providerCount,
      chunks,
    };
  }
  const summaryChunks = parseChunkList(value.summaryChunks, summaryChunkNamePattern, "summaryChunks");
  if (
    !Array.isArray(value.chunkCounts) ||
    value.chunkCounts.length !== chunks.length ||
    !value.chunkCounts.every(
      (count): count is number => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
    ) ||
    value.chunkCounts.reduce((sum, count) => sum + count, 0) !== value.providerCount
  ) {
    throw new Error("Cloudflare asset catalog index chunkCounts must match chunks and providerCount");
  }
  return {
    version: 2,
    providerCount: value.providerCount,
    chunks,
    chunkCounts: value.chunkCounts,
    summaryChunks,
  };
}

function parseChunkList(value: unknown, pattern: RegExp, field: string): string[] {
  if (!Array.isArray(value) || !value.every((chunk): chunk is string => typeof chunk === "string")) {
    throw new Error(`Cloudflare asset catalog index ${field} must be an array of strings`);
  }
  if (!value.every((chunk) => pattern.test(chunk))) {
    throw new Error("Cloudflare asset catalog index contains an invalid chunk name");
  }
  if (new Set(value).size !== value.length) {
    throw new Error("Cloudflare asset catalog index contains duplicate chunks");
  }
  return value;
}

async function requireSummaryProviderArrayAsset(
  assets: AssetsBinding,
  path: string,
): Promise<CatalogProviderMetadata[]> {
  const value = await readJsonAsset(assets, path);
  if (!Array.isArray(value)) {
    throw new Error(`Cloudflare asset catalog must be an array: ${path}`);
  }
  return value as CatalogProviderMetadata[];
}

async function requireProviderArrayAsset(assets: AssetsBinding, path: string): Promise<ProviderDefinition[]> {
  return requireProviderArray(await readJsonAsset(assets, path), path);
}

function requireProviderArray(value: unknown, path: string): ProviderDefinition[] {
  if (!Array.isArray(value)) {
    throw new Error(`Cloudflare asset catalog must be an array: ${path}`);
  }

  return value as ProviderDefinition[];
}

/**
 * Read one catalog asset as JSON.
 *
 * `not_found_handling: "single-page-application"` (see `wrangler.example.jsonc`) makes the assets
 * binding answer an unknown path with `index.html` and status 200 rather than 404, and it does so
 * for binding fetches regardless of the request's `Accept` header. A missing index or chunk is
 * therefore detected by the response content type as well as by the status, otherwise the SPA shell
 * would be parsed as catalog JSON.
 */
async function readJsonAsset(assets: AssetsBinding, path: string): Promise<unknown> {
  const response = await fetchAsset(assets, path);
  if (response.status === 404) {
    throw assetRequestError(path, "returned 404");
  }
  if (!response.ok) {
    throw assetRequestError(path, `returned ${response.status}`);
  }

  const contentType = response.headers.get("content-type");
  if (!isJsonContentType(contentType)) {
    throw assetRequestError(path, `returned content type ${contentType ?? "(none)"} instead of JSON`);
  }

  return await readResponseJson(response, path);
}

function fetchAsset(assets: AssetsBinding, path: string): Promise<Response> {
  return assets.fetch(
    new Request(new URL(path, "https://assets.local"), {
      headers: { accept: "application/json" },
    }),
  );
}

function isJsonContentType(contentType: string | null): boolean {
  return contentType !== null && jsonContentTypePattern.test(contentType.split(";", 1)[0]!.trim());
}

async function readResponseJson(response: Response, path: string): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new Error(`Cloudflare asset catalog contains invalid JSON: ${path}`);
  }
}

function assetRequestError(path: string, reason: string): Error {
  return new Error(`Cloudflare asset catalog request failed: ${path} ${reason}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
