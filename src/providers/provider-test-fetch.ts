import type { Mock } from "vitest";

import { vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../core/guarded-fetch.ts";

/** Simulate a stalled upstream and let the caller cancel after the request starts. */
export function stalledFetch(onCall?: () => void): Mock<typeof fetch> {
  return vi.fn<typeof fetch>(async (_url, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error("Request sent without a signal");
    signal.throwIfAborted();
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      onCall?.();
    });
  });
}

/** Use with beforeEach to simulate public DNS and restore the unit test defaults after each request test. */
export function setupProviderFetchTest(): () => void {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  return () => {
    vi.unstubAllGlobals();
    setDefaultGuardedFetchDnsLookup(null);
  };
}

/** Record the outgoing requests and answer them with the supplied handler. */
export function stubFetch(handler: (request: Request) => Response | Promise<Response>): Request[] {
  const calls: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    calls.push(request);
    return handler(request);
  });
  return calls;
}
