import { describe, expect, it, vi } from "vitest";
import { stalledFetch } from "../provider-test-fetch.ts";
import { amaraActionHandlers, validateAmaraCredential } from "./runtime.ts";

function listLanguages(fetcher: typeof fetch, signal?: AbortSignal) {
  return amaraActionHandlers.list_languages({}, { apiKey: "test-key", fetcher, signal });
}

describe("amara runtime error handling", () => {
  it("preserves non-JSON error bodies", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>502 Bad Gateway</html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
    );

    await expect(listLanguages(fetcher)).rejects.toMatchObject({
      status: 502,
      message: "<html>502 Bad Gateway</html>",
    });
  });

  it("extracts the message from JSON error bodies", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ detail: "Invalid API key" }, { status: 401 }));

    await expect(validateAmaraCredential({ apiKey: "bad-key" }, fetcher)).rejects.toMatchObject({
      status: 400,
      message: "Invalid API key",
    });
  });

  it("falls back to the status for empty bodies", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 503 }));

    await expect(listLanguages(fetcher)).rejects.toMatchObject({
      status: 503,
      message: "amara request failed with 503",
    });
  });

  it("maps a caller abort to 504", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(listLanguages(fetcher, controller.signal)).rejects.toMatchObject({
      status: 504,
      message: "Amara request timed out",
    });
  });

  it("reports 504 when the caller aborts while an error body is read", async () => {
    const controller = new AbortController();
    const body = new ReadableStream({
      pull(stream) {
        controller.abort();
        stream.error(controller.signal.reason);
      },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 500 }));

    await expect(validateAmaraCredential({ apiKey: "test-key" }, fetcher, controller.signal)).rejects.toMatchObject({
      status: 504,
      message: "Amara request timed out",
    });
  });
});
