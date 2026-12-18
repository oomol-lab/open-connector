import type { CatalogLocale } from "./catalog-localization/localization.ts";
import type { ProviderAuthSetup } from "./core/provider-setup.ts";
import type { ActionDefinition, AuthType, ProviderDefinition, ProviderScenario } from "./core/types.ts";

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { readCatalogIndex } from "./catalog-index.ts";
import { loadFileCatalog } from "./catalog-lazy-schemas.ts";
import { catalogSetupLabels, localizeProvider } from "./catalog-localization/localization.ts";
import { sortProviders } from "./core/catalog.ts";
import { resolveProviderScenario } from "./core/provider-scenarios.ts";
import { describeProviderAuth } from "./core/provider-setup.ts";

export type ActionExecutionStatus = {
  locallyExecutable: boolean;
  catalogOnly: boolean;
  requiredAuthTypes: AuthType[];
  authTypesSource: "action" | "provider";
  noAuthRunnable: boolean;
  needsCredential: boolean;
};

export type RuntimeActionDefinition = ActionDefinition & {
  execution: ActionExecutionStatus;
};

export type RuntimeProviderDefinition = Omit<ProviderDefinition, "actions"> & {
  actions: RuntimeActionSummary[];
  /** Stable task-oriented category supplied to local catalog clients. */
  scenario: ProviderScenario;
  execution: {
    actionCount: number;
    locallyExecutableActionCount: number;
    catalogOnlyActionCount: number;
  };
};

/**
 * Action without its JSON schemas.
 *
 * `inputSchema`/`outputSchema` are ~85% of the serialized catalog but are only
 * needed by the single action detail view, which fetches the full action from
 * `/api/actions/:actionId`. List views read metadata only.
 */
export type RuntimeActionSummary = Omit<RuntimeActionDefinition, "inputSchema" | "outputSchema">;
export type CatalogProviderMetadata = Omit<ProviderDefinition, "actions"> & {
  actions: readonly Omit<ActionDefinition, "inputSchema" | "outputSchema">[];
};

/** One provider as `/api/providers` serves it to list views: metadata plus schema-free actions. */
export type ProviderSummaryDefinition = Omit<RuntimeProviderDefinition, "actions"> & {
  actions: RuntimeActionSummary[];
  /** Host form metadata derived from the same provider definitions. */
  setup: ProviderAuthSetup[];
};

export interface ProviderDisplayCatalog {
  providers: (RuntimeProviderDefinition & { categoryDisplayNames?: Record<string, string> })[];
  readonly providerSummariesJson: Uint8Array<ArrayBuffer>;
  readonly providerSummariesEtag: string;
  /** Compact provider summaries without the 23k+ action list, for fast list/overview rendering. */
  readonly providerBriefsJson: Uint8Array<ArrayBuffer>;
  readonly providerBriefsEtag: string;
}

/**
 * In-memory view of generated catalog JSON.
 *
 * `actionsById` is built at load time so request handlers do not repeatedly
 * scan every provider.
 */
export type CatalogStore = {
  providers: RuntimeProviderDefinition[];
  getProviderDisplay(locale: CatalogLocale): ProviderDisplayCatalog;
  /**
   * Schema-free view of `providers`, serialized once as UTF-8 bytes because the
   * catalog is immutable at runtime. Served verbatim by `/api/providers` so the
   * dashboard does not download every action schema on load, and so the
   * response is neither re-serialized per request nor able to drift from
   * {@link providerSummariesEtag}. Bytes rather than a string: the catalog
   * contains code points above U+00FF, which makes the engine keep a JS string
   * of it as UTF-16 at twice the size.
   */
  providerSummariesJson: Uint8Array<ArrayBuffer>;
  /**
   * Stable ETag for `providerSummariesJson`, computed from the JSON string
   * before it is encoded so it stays what earlier releases sent. The catalog is
   * immutable at runtime, so this is computed once and lets `/api/providers`
   * answer conditional requests with `304 Not Modified`.
   */
  providerSummariesEtag: string;
  actions: RuntimeActionSummary[];
  actionsById: Map<string, RuntimeActionSummary>;
  getAction(id: string): Promise<RuntimeActionDefinition | undefined>;
  executableActionIds: Set<string>;
};

export interface CreateCatalogStoreOptions {
  executableActionIds?: Iterable<string>;
}

/** Which actions of a catalog the runtime may execute locally, independent of where the catalog is read from. */
export interface ExecutableActionOptions extends CreateCatalogStoreOptions {
  /** Mark every catalog action owned by these locally loaded provider services as executable. */
  executableServices?: Iterable<string>;
}

export interface LoadCatalogOptions extends ExecutableActionOptions {
  /** Keep action schemas on disk and read them back on demand (see `OOMOL_CONNECT_CATALOG_LAZY_SCHEMAS`). */
  lazySchemas?: boolean;
  /**
   * Provider files whose schemas stay cached at once in lazy mode. Must be a positive integer. Defaults to
   * `defaultLazySchemaCacheFiles` from `catalog-lazy-schemas.ts`, which the server reads from
   * `OOMOL_CONNECT_CATALOG_SCHEMA_CACHE_FILES`.
   */
  lazySchemaCacheFiles?: number;
  /**
   * Startup index written by `npm run generate:catalog` next to the catalog directory
   * (`catalog/apps-index.json`). Given together with `lazySchemas`, startup reads it instead of every
   * provider file; ignored otherwise.
   */
  lazySchemaIndexFile?: string;
  /**
   * Providers supplied by the host instead of `catalogDir`, already validated by `registerCustomProviders`, merged
   * into the loaded catalog. A service that is already in `catalogDir` is rejected rather than shadowed.
   */
  customProviders?: readonly ProviderDefinition[];
}

export function createCatalogStore(
  providers: ProviderDefinition[],
  options: CreateCatalogStoreOptions = {},
): CatalogStore {
  const definitions = new Map(
    providers.flatMap((provider) => provider.actions.map((action) => [action.id, action] as const)),
  );
  const metadata = providers.map((provider) => ({
    ...provider,
    actions: provider.actions.map(({ inputSchema: _input, outputSchema: _output, ...action }) => action),
  }));
  return createCatalogFromMetadata(metadata, async (id) => definitions.get(id)!, options);
}

/** Build runtime metadata without reading action schemas; callers supply the explicit detail reader. */
export function createCatalogFromMetadata(
  providers: CatalogProviderMetadata[],
  readAction: (id: string) => Promise<ActionDefinition>,
  options: CreateCatalogStoreOptions,
): CatalogStore {
  const sortedProviders = sortProviders(providers);
  const executableActions = new Set(options.executableActionIds ?? []);
  const runtimeProviders = sortedProviders.map((provider): RuntimeProviderDefinition => {
    const actions = provider.actions.map((action): RuntimeActionSummary => {
      return { ...action, execution: createActionExecutionStatus(provider, action, executableActions) };
    });

    return {
      ...provider,
      actions,
      scenario: resolveProviderScenario(provider),
      execution: {
        actionCount: actions.length,
        locallyExecutableActionCount: actions.filter((action) => action.execution.locallyExecutable).length,
        catalogOnlyActionCount: actions.filter((action) => action.execution.catalogOnly).length,
      },
    };
  });
  const actions = runtimeProviders.flatMap((provider) => provider.actions);

  const createDisplay = (
    displayProviders: (RuntimeProviderDefinition & { categoryDisplayNames?: Record<string, string> })[],
    locale: CatalogLocale,
  ): ProviderDisplayCatalog => {
    let summaries: { json: Uint8Array<ArrayBuffer>; etag: string } | undefined;
    let briefs: { json: Uint8Array<ArrayBuffer>; etag: string } | undefined;
    const ensureSummaries = () => {
      if (!summaries) {
        const json = JSON.stringify(displayProviders.map((provider) => toProviderSummary(provider, locale)));
        // TextEncoder rather than Buffer: the Cloudflare Workers build shares this function.
        summaries = {
          json: new TextEncoder().encode(json),
          etag: weakEtag(json),
        };
      }
      return summaries;
    };
    const ensureBriefs = () => {
      if (!briefs) {
        const json = JSON.stringify(displayProviders.map((provider) => toProviderBrief(provider, locale)));
        briefs = {
          json: new TextEncoder().encode(json),
          etag: weakEtag(json),
        };
      }
      return briefs;
    };
    return {
      providers: displayProviders,
      get providerSummariesJson() {
        return ensureSummaries().json;
      },
      get providerSummariesEtag() {
        return ensureSummaries().etag;
      },
      get providerBriefsJson() {
        return ensureBriefs().json;
      },
      get providerBriefsEtag() {
        return ensureBriefs().etag;
      },
    };
  };

  const englishDisplay = createDisplay(runtimeProviders, "en");
  const displays = new Map<CatalogLocale, ProviderDisplayCatalog>([["en", englishDisplay]]);

  const actionsById = new Map(actions.map((action) => [action.id, action]));
  // Follow the source object's lifetime so the file LRU still controls schema retention.
  const definitions = new WeakMap<ActionDefinition, RuntimeActionDefinition>();
  return {
    providers: runtimeProviders,
    get providerSummariesJson() {
      return englishDisplay.providerSummariesJson;
    },
    get providerSummariesEtag() {
      return englishDisplay.providerSummariesEtag;
    },
    getProviderDisplay(locale) {
      const existing = displays.get(locale);
      if (existing) return existing;
      const providers = runtimeProviders.map((provider) => localizeProvider(provider, locale));
      const display = createDisplay(providers, locale);
      displays.set(locale, display);
      return display;
    },
    actions,
    actionsById,
    async getAction(id) {
      const summary = actionsById.get(id);
      if (!summary) return undefined;
      const source = await readAction(id);
      let definition = definitions.get(source);
      if (!definition) {
        definition = { ...source, ...summary };
        definitions.set(source, definition);
      }
      return definition;
    },
    executableActionIds: executableActions,
  };
}

/**
 * Content-derived ETag using a pure-JS FNV-1a hash. Runtime-agnostic (no
 * `node:crypto`, so the Cloudflare Workers build shares this path) and computed
 * once per catalog. Emitted as a weak validator because the response body may
 * be gzip-transformed downstream. It hashes UTF-16 code units and reports the
 * UTF-16 length, so it takes the JSON string rather than the UTF-8 bytes the
 * store keeps; hashing the bytes would change every ETag clients have cached.
 */
function weakEtag(content: string): string {
  let hash = 0x811c_9dc5;
  for (let index = 0; index < content.length; index++) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 0x0100_0193);
  }
  const digest = (hash >>> 0).toString(16).padStart(8, "0");
  return `W/"${content.length.toString(16)}-${digest}"`;
}

function toProviderSummary(
  provider: RuntimeProviderDefinition,
  locale: CatalogLocale = "en",
): ProviderSummaryDefinition {
  return {
    ...provider,
    actions: provider.actions,
    setup: provider.auth.map((auth) => describeProviderAuth(auth, catalogSetupLabels[locale])),
  };
}

/**
 * Compact provider entry for `/api/providers?view=summary`: omits the 23k+ action list
 * (counts remain in `execution`) and the redundant raw `auth` field superseded by `setup`.
 */
function toProviderBrief(
  provider: RuntimeProviderDefinition,
  locale: CatalogLocale = "en",
): Omit<ProviderSummaryDefinition, "auth"> {
  const { auth, actions: _actions, ...rest } = provider;
  return {
    ...rest,
    actions: [],
    setup: auth.map((entry) => describeProviderAuth(entry, catalogSetupLabels[locale])),
  };
}

/** Load metadata eagerly; schema reads are explicit through getAction. */
export async function loadCatalog(catalogDir: string, options: LoadCatalogOptions = {}): Promise<CatalogStore> {
  const entries = await readdir(catalogDir, { withFileTypes: true });
  const fileNames = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name);
  const filePaths = fileNames.map((name) => join(catalogDir, name));
  const extra = prepareExtraProviders(options.customProviders ?? []);
  if (options.lazySchemas) {
    const indexed = options.lazySchemaIndexFile
      ? await readCatalogIndex({ indexFile: options.lazySchemaIndexFile, catalogDir, fileNames })
      : undefined;
    const source = await loadFileCatalog(filePaths, indexed, options.lazySchemaCacheFiles);
    assertNoServiceOverlap(source.providers, extra.metadata);
    const providers = [...source.providers, ...extra.metadata];
    return createCatalogFromMetadata(providers, async (id) => extra.actions.get(id) ?? source.readAction(id), {
      executableActionIds: resolveExecutableActionIds(providers, options),
    });
  }
  const loaded = await readProviderFiles(filePaths);
  assertNoServiceOverlap(loaded, extra.metadata);
  const providers = [...loaded, ...extra.definitions];
  return createCatalogStore(providers, { executableActionIds: resolveExecutableActionIds(providers, options) });
}

interface ExtraProviders {
  definitions: ProviderDefinition[];
  metadata: CatalogProviderMetadata[];
  actions: Map<string, ActionDefinition>;
}

/** Split host-supplied providers, already validated by `registerCustomProviders`, into schema-free metadata plus an action-schema lookup. */
function prepareExtraProviders(definitions: readonly ProviderDefinition[]): ExtraProviders {
  const actions = new Map(definitions.flatMap((definition) => definition.actions.map((action) => [action.id, action])));
  const metadata = definitions.map((provider) => ({
    ...provider,
    actions: provider.actions.map(({ inputSchema: _input, outputSchema: _output, ...action }) => action),
  }));
  return { definitions: [...definitions], metadata, actions };
}

/** Append host-supplied providers to an eagerly loaded catalog, rejecting a service id the catalog already has. */
export function mergeCustomProviders(
  loaded: readonly ProviderDefinition[],
  extras: readonly ProviderDefinition[],
): ProviderDefinition[] {
  const extra = prepareExtraProviders(extras);
  assertNoServiceOverlap(loaded, extra.metadata);
  return [...loaded, ...extra.definitions];
}

function assertNoServiceOverlap(loaded: readonly { service: string }[], extra: readonly { service: string }[]): void {
  const existing = new Set(loaded.map((provider) => provider.service));
  for (const provider of extra) {
    if (existing.has(provider.service))
      throw new Error(`Provider service already exists in the catalog: ${provider.service}`);
  }
}

/** Resolve provider-level executable services into the exact action ids present in a loaded catalog. */
export function resolveExecutableActionIds(
  providers: CatalogProviderMetadata[],
  options: ExecutableActionOptions = {},
): Set<string> {
  const actionIds = new Set(options.executableActionIds ?? []);
  const services = new Set(options.executableServices ?? []);
  for (const provider of providers) {
    if (services.has(provider.service)) {
      for (const action of provider.actions) {
        actionIds.add(action.id);
      }
    }
  }
  return actionIds;
}

function createActionExecutionStatus(
  provider: Pick<ProviderDefinition, "authTypes">,
  action: Pick<ActionDefinition, "id" | "authTypes">,
  executableActions: Set<string>,
): ActionExecutionStatus {
  const locallyExecutable = executableActions.has(action.id);
  const authTypes = action.authTypes ?? provider.authTypes;
  if (action.authTypes && (!authTypes.length || authTypes.some((type) => !provider.authTypes.includes(type)))) {
    throw new Error(`Invalid action authentication types: ${action.id}`);
  }
  return {
    locallyExecutable,
    catalogOnly: !locallyExecutable,
    requiredAuthTypes: authTypes,
    authTypesSource: action.authTypes ? "action" : "provider",
    noAuthRunnable: authTypes.includes("no_auth"),
    needsCredential: !authTypes.includes("no_auth"),
  };
}

/** Provider files whose reads `readProviderFiles` keeps in flight before it parses them. */
const providerReadBatchSize = 4;

/**
 * Read and parse provider files a few at a time, in directory order.
 *
 * Starting every read at once lets the reads outrun the parses that consume them, so the text of
 * most of the catalog is alive at the same moment, and the allocator keeps that peak resident long
 * after startup. A small batch bounds the unparsed text to a few files while still overlapping
 * enough reads that startup does not wait on one file at a time.
 */
async function readProviderFiles(filePaths: string[]): Promise<ProviderDefinition[]> {
  const providers: ProviderDefinition[] = [];
  for (let start = 0; start < filePaths.length; start += providerReadBatchSize) {
    const batch = filePaths.slice(start, start + providerReadBatchSize);
    providers.push(
      ...(await Promise.all(
        batch.map(async (filePath) => JSON.parse(await readFile(filePath, "utf8")) as ProviderDefinition),
      )),
    );
  }

  return providers;
}
