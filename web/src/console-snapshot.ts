import type { AppLang } from "./i18n-runtime";
import type { AppData, ProviderDefinition } from "./model";

/**
 * Last console state seen by this browser, kept in IndexedDB so a reload can paint at once and
 * revalidate in the background instead of waiting on the network behind a blank screen.
 *
 * Only what the console lists is kept. Run payload summaries are dropped before writing because an
 * action's input or output can carry a secret, and Vault data never passes through here at all.
 * The snapshot is cleared on logout and whenever the server stops accepting the session.
 */

const databaseName = "oomol-connect-console";
const storeName = "snapshot";
const stateKey = "state";
const snapshotVersion = 1;

export type SnapshotCatalogMode = "summary" | "full";

export interface ConsoleSnapshotAuth {
  adminAuthConfigured: boolean;
  authenticated: boolean;
}

export interface ConsoleSnapshotCatalog {
  locale: AppLang;
  mode: SnapshotCatalogMode;
  etag?: string;
  providers: ProviderDefinition[];
}

export interface ConsoleSnapshot {
  authSession: ConsoleSnapshotAuth;
  data: Omit<AppData, "providers">;
  catalog?: ConsoleSnapshotCatalog;
}

interface StoredState {
  version: number;
  authSession: ConsoleSnapshotAuth;
  data: Omit<AppData, "providers">;
}

interface StoredCatalog extends ConsoleSnapshotCatalog {
  version: number;
}

/** Drop the fields a snapshot must not keep; everything else is what the console already lists. */
export function toSnapshotData(data: AppData): Omit<AppData, "providers"> {
  const { providers: _providers, ...rest } = data;
  return {
    ...rest,
    runs: data.runs.map(({ inputSummary: _input, outputSummary: _output, ...run }) => run),
  };
}

/**
 * Read the stored state and the smallest stored catalog that satisfies `mode` in `locale`.
 * Resolves to `undefined` when nothing usable is stored or storage is unavailable.
 */
export async function readConsoleSnapshot(
  locale: AppLang,
  mode: SnapshotCatalogMode | "none",
): Promise<ConsoleSnapshot | undefined> {
  try {
    const database = await openDatabase();
    if (!database) return undefined;
    try {
      const catalogKeys = mode === "full" ? ["full"] : ["summary", "full"];
      const [state, ...catalogs] = await Promise.all([
        readValue<StoredState>(database, stateKey),
        ...catalogKeys.map((key) => readValue<StoredCatalog>(database, catalogKey(key as SnapshotCatalogMode))),
      ]);
      if (!state || state.version !== snapshotVersion || !state.authSession.authenticated) return undefined;
      const catalog = catalogs.find((entry) => entry?.version === snapshotVersion && entry.locale === locale);
      return {
        authSession: state.authSession,
        data: state.data,
        catalog: catalog && {
          locale: catalog.locale,
          mode: catalog.mode,
          etag: catalog.etag,
          providers: catalog.providers,
        },
      };
    } finally {
      database.close();
    }
  } catch {
    return undefined;
  }
}

export function writeConsoleState(authSession: ConsoleSnapshotAuth, data: AppData): void {
  const state: StoredState = { version: snapshotVersion, authSession, data: toSnapshotData(data) };
  void writeValue(stateKey, state);
}

export function writeConsoleCatalog(catalog: ConsoleSnapshotCatalog): void {
  const stored: StoredCatalog = { ...catalog, version: snapshotVersion };
  void writeValue(catalogKey(catalog.mode), stored);
}

/** Remove every stored record. Called on logout and when the server rejects the session. */
export async function clearConsoleSnapshot(): Promise<void> {
  try {
    const database = await openDatabase();
    if (!database) return;
    try {
      await runRequest(database.transaction(storeName, "readwrite").objectStore(storeName).clear());
    } finally {
      database.close();
    }
  } catch {
    // Storage is best effort; the next authenticated load overwrites whatever is left.
  }
}

function catalogKey(mode: SnapshotCatalogMode): string {
  return `catalog:${mode}`;
}

async function writeValue(key: string, value: unknown): Promise<void> {
  try {
    const database = await openDatabase();
    if (!database) return;
    try {
      await runRequest(database.transaction(storeName, "readwrite").objectStore(storeName).put(value, key));
    } finally {
      database.close();
    }
  } catch {
    // A full or blocked store only costs the next reload its instant paint.
  }
}

function readValue<T>(database: IDBDatabase, key: string): Promise<T | undefined> {
  return runRequest<T | undefined>(database.transaction(storeName, "readonly").objectStore(storeName).get(key));
}

function openDatabase(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
  const request = indexedDB.open(databaseName, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(storeName);
  };
  return runRequest(request);
}

function runRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}
