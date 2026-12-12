import { describe, expect, it, vi } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { whoisfreaksActionHandlers } from "./runtime.ts";

async function failure(error: unknown): Promise<ProviderRequestError> {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(error);
  const result = await whoisfreaksActionHandlers
    .check_domain_availability({ domain: "example.com" }, { apiKey: "key", fetcher })
    .catch((caught: unknown) => caught);
  expect(result).toBeInstanceOf(ProviderRequestError);
  return result as ProviderRequestError;
}

describe("WhoisFreaks request failures", () => {
  it("reports a request stopped by an AbortSignal.timeout deadline as a 504", async () => {
    // AbortSignal.timeout() aborts with a TimeoutError, not an AbortError.
    const error = await failure(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    expect(error.status).toBe(504);
  });

  it("still reports an aborted request as a 504 and a network failure as a 502", async () => {
    expect((await failure(new DOMException("This operation was aborted", "AbortError"))).status).toBe(504);
    expect((await failure(new TypeError("fetch failed"))).status).toBe(502);
  });
});
