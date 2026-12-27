import { describe, expect, it, vi } from "vitest";
import { credentialValidators } from "./executors.ts";

describe("planyo executors error handling", () => {
  it("preserves HTTP status and non-JSON error body on failed responses", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>503 Service Unavailable</html>", {
        status: 503,
        headers: { "content-type": "text/html" },
      }),
    );

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 503,
      message: "Planyo 503: <html>503 Service Unavailable</html>",
    });
  });

  it("falls back to Invalid API response on empty non-OK bodies", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 502 }));

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 502,
      message: "Planyo 502: Invalid API response",
    });
  });

  it("extracts response_code and response_message from JSON error bodies", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ response_code: 1, response_message: "Invalid API key" }, { status: 401 }));

    await expect(credentialValidators.apiKey!({ apiKey: "bad-key", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 401,
      message: "Planyo 1: Invalid API key",
    });
  });

  it("maps HTTP 200 with non-zero response_code to 502", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ response_code: 3, response_message: "Unknown site" }, { status: 200 }));

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 502,
      message: "Planyo 3: Unknown site",
    });
  });

  it("returns response data on HTTP 200 with response_code 0", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ response_code: 0, data: { name: "Demo Site" } }, { status: 200 }));

    const result = await credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher });
    expect(result).toEqual({ profile: { displayName: "Demo Site" }, metadata: {} });
  });

  it("forwards abort signal in credentialValidators.apiKey and maps abort to 504", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      if (init?.signal?.aborted) {
        throw init.signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      return Response.json({ response_code: 0, data: { name: "Demo Site" } }, { status: 200 });
    });

    await expect(
      credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher, signal: controller.signal }),
    ).rejects.toMatchObject({
      status: 504,
    });
  });
});
