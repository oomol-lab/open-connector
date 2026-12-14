const maxCrossRequestRetries = 3;

/**
 * Return whether `error` is Cloudflare Workers' `handle_cross_request_promise_resolution` error,
 * raised when a request awaits a pending promise whose creating request ended before settlement.
 */
export function isCrossRequestEndedPromiseError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message.includes("created by a request that has since ended") ||
    error.message.includes("handle_cross_request_promise_resolution")
  );
}

/**
 * A one-slot promise cache for work that should run once per process and be shared by every caller.
 *
 * Boot work such as loading a catalog, deriving a secret codec or importing an optional module is
 * memoized in module state so many requests pay for it once. Memoizing a *rejected* promise would
 * turn one transient failure into sustained errors for as long as the process (or Workers isolate)
 * lives, with no self-healing in between. Each slot therefore drops itself as soon as its promise
 * rejects, so the next caller retries, while concurrent callers still share the in-flight promise
 * and do the work once.
 *
 * Settled values are stored directly so later callers do not await a promise created in an earlier
 * request context. On Cloudflare Workers with `handle_cross_request_promise_resolution`, if the
 * request that started an in-flight promise ends before settlement, workerd drops that I/O without
 * rejecting the original promise and throws when another request awaits it; the cache detects that
 * error, evicts the dead slot, and retries in the current request context.
 */
export class PromiseCache<T> {
  private entry: PromiseCacheEntry<T> | undefined;

  /**
   * Return the cached value or in-flight promise for `key`, creating and memoizing it when the slot
   * holds another key or is empty. `create` runs synchronously on a miss, so a burst of concurrent
   * callers arriving before the first one settles all share the same in-flight work.
   */
  async get(key: string, create: () => Promise<T>): Promise<T> {
    for (let retry = 0; ; retry++) {
      const existing = this.entry;
      if (existing?.key === key) {
        if (existing.settled) {
          return existing.value;
        }
        try {
          return await existing.promise;
        } catch (error) {
          if (retry < maxCrossRequestRetries && isCrossRequestEndedPromiseError(error)) {
            if (this.entry === existing) {
              this.entry = undefined;
            }
            continue;
          }
          throw error;
        }
      }

      const created = create();
      const entry: PendingPromiseCacheEntry<T> = {
        key,
        settled: false,
        promise: created,
      };
      this.entry = entry;
      const tracked = created.then(
        (value) => {
          if (this.entry === entry) {
            this.entry = { key, settled: true, value };
          }
          return value;
        },
        (error: unknown) => {
          if (this.entry === entry) {
            this.entry = undefined;
          }
          throw error;
        },
      );
      entry.promise = tracked;
      // Attach a no-op rejection handler so an evicted entry never surfaces as an unhandled
      // rejection when nobody else awaits the tracked promise.
      void tracked.catch(() => {});
      return await tracked;
    }
  }
}

type PromiseCacheEntry<T> = PendingPromiseCacheEntry<T> | SettledPromiseCacheEntry<T>;

interface PendingPromiseCacheEntry<T> {
  key: string;
  settled: false;
  promise: Promise<T>;
}

interface SettledPromiseCacheEntry<T> {
  key: string;
  settled: true;
  value: T;
}
