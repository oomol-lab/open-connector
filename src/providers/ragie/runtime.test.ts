import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators } from "./executors.ts";
import { ragieActionHandlers, validateRagieCredential } from "./runtime.ts";

function getDocument(documentId: string, fetcher: typeof fetch, signal?: AbortSignal) {
  return ragieActionHandlers.get_document({ documentId }, { apiKey: "test-key", fetcher, signal });
}

function getPartition(partitionId: string, fetcher: typeof fetch, signal?: AbortSignal) {
  return ragieActionHandlers.get_partition({ partitionId }, { apiKey: "test-key", fetcher, signal });
}

function stalledFetch(onCall?: () => void) {
  return vi.fn<typeof fetch>(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        onCall?.();
      }),
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ragie runtime path encoding and error handling", () => {
  it("encodes documentId and partitionId path segments", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        id: "doc/1?x=1",
        name: "Doc",
        status: "ready",
        partition: "part/1#frag",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      }),
    );

    await getDocument("doc/1?x=1", fetcher);
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.ragie.ai/documents/doc%2F1%3Fx%3D1");

    const partitionFetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        name: "part/1#frag",
      }),
    );

    await getPartition("part/1#frag", partitionFetcher);
    expect(partitionFetcher.mock.calls[0]?.[0]).toBe("https://api.ragie.ai/partitions/part%2F1%23frag");
  });

  it("rejects dot segments for documentId and partitionId", () => {
    const fetcher = vi.fn<typeof fetch>();

    expect(() => getDocument("..", fetcher)).toThrow("Path segments cannot be . or ..");
    expect(() => getPartition(".", fetcher)).toThrow("Path segments cannot be . or ..");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("preserves non-JSON error bodies", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>502 Bad Gateway</html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
    );

    await expect(getDocument("doc-1", fetcher)).rejects.toMatchObject({
      status: 500,
      message: "<html>502 Bad Gateway</html>",
    });
  });

  it("maps non-JSON 200 responses to 502 instead of throwing SyntaxError", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>OK</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );

    await expect(getDocument("doc-1", fetcher)).rejects.toMatchObject({
      status: 502,
      message: "Ragie returned invalid JSON",
    });
  });

  it("extracts detail from JSON error bodies and falls back on empty bodies", async () => {
    const jsonFetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ detail: "Invalid API key" }, { status: 401 }));

    await expect(validateRagieCredential({ apiKey: "bad-key" }, jsonFetcher)).rejects.toMatchObject({
      status: 400,
      message: "Invalid API key",
    });

    const emptyFetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 503 }));

    await expect(getDocument("doc-1", emptyFetcher)).rejects.toMatchObject({
      status: 500,
      message: "Ragie request failed with status 503",
    });
  });

  it("skips empty JSON error fields and falls back to the next field or status message", async () => {
    const nextFieldFetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ detail: "", error: "   ", message: "Rate limited" }, { status: 429 }));

    await expect(getDocument("doc-1", nextFieldFetcher)).rejects.toMatchObject({
      status: 429,
      message: "Rate limited",
    });

    const allEmptyFetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ detail: "", error: "", message: "   " }, { status: 503 }));

    await expect(getDocument("doc-1", allEmptyFetcher)).rejects.toMatchObject({
      status: 500,
      message: "Ragie request failed with status 503",
    });
  });

  it("maps network failures to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(getDocument("doc-1", fetcher)).rejects.toMatchObject({
      status: 502,
      message: "Ragie request failed: fetch failed",
    });
  });

  it("maps caller aborts to 504 in actions and credential validation", async () => {
    const actionController = new AbortController();
    const actionFetcher = stalledFetch(() => actionController.abort());

    await expect(getDocument("doc-1", actionFetcher, actionController.signal)).rejects.toMatchObject({
      status: 504,
      message: "Ragie request timed out",
    });

    const validatorController = new AbortController();
    const validatorFetcher = stalledFetch(() => validatorController.abort());

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-key", values: {} },
        {
          fetcher: validatorFetcher,
          signal: validatorController.signal,
        },
      ),
    ).rejects.toMatchObject({
      status: 504,
      message: "Ragie request timed out",
    });
  });

  it("reports 504 when the caller aborts while reading an error body", async () => {
    const controller = new AbortController();
    const body = new ReadableStream({
      pull(stream) {
        controller.abort();
        stream.error(controller.signal.reason);
      },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 500 }));

    await expect(validateRagieCredential({ apiKey: "test-key" }, fetcher, controller.signal)).rejects.toMatchObject({
      status: 504,
      message: "Ragie request timed out",
    });
  });

  it("times out a stalled request", async () => {
    vi.useFakeTimers();
    const assertion = expect(getDocument("doc-1", stalledFetch())).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });
});
