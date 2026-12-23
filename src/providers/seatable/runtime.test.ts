import { afterEach, describe, expect, it, vi } from "vitest";
import { createSeaTableContext, seatableActionHandlers, validateSeaTableCredential } from "./runtime.ts";

const values = { serverUrl: "https://cloud.seatable.io" };

function baseTokenResponse() {
  return Response.json({
    access_token: "base-token",
    dtable_uuid: "base-uuid",
    dtable_server: "https://cloud.seatable.io/api-gateway/",
    dtable_name: "CRM",
    workspace_id: 3,
  });
}

/** Exchange the API token successfully, then answer the base request with `respond`. */
function baseFetcher(respond: typeof fetch) {
  return vi.fn<typeof fetch>(respond).mockResolvedValueOnce(baseTokenResponse());
}

async function getMetadata(fetcher: typeof fetch, signal?: AbortSignal) {
  const context = await createSeaTableContext(values, "api-token", fetcher, signal);
  return seatableActionHandlers.get_metadata({}, context);
}

/** Settle only when the request signal aborts, like a stalled upstream. */
function stall(onCall?: () => void): typeof fetch {
  return (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      onCall?.();
    });
}

/** A response whose body aborts the caller while it is being read. */
function abortingBody(controller: AbortController, status: number) {
  return new Response(
    new ReadableStream({
      pull(stream) {
        controller.abort();
        stream.error(controller.signal.reason);
      },
    }),
    { status },
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SeaTable requests", () => {
  it("exchanges the API token and reads the base metadata", async () => {
    const fetcher = baseFetcher(async () => Response.json({ tables: [{ name: "Leads" }] }));

    await expect(validateSeaTableCredential(values, "api-token", fetcher)).resolves.toMatchObject({
      profile: { accountId: "seatable:base-uuid", displayName: "CRM" },
      metadata: { tableCount: 1 },
    });
  });

  it.each([
    { upstream: 401, status: 401 },
    { upstream: 403, status: 403 },
    { upstream: 404, status: 400 },
    { upstream: 429, status: 429 },
    { upstream: 503, status: 502 },
  ])("maps a non-JSON $upstream response to $status and keeps its text", async ({ upstream, status }) => {
    const respond = async () => new Response("upstream error", { status: upstream });
    const expected = { status, message: "upstream error", details: "upstream error" };

    await expect(createSeaTableContext(values, "api-token", respond)).rejects.toMatchObject(expected);
    await expect(getMetadata(baseFetcher(respond))).rejects.toMatchObject(expected);
  });

  it("reports a non-JSON credential rejection as invalid input", async () => {
    const respond = async () => new Response("Forbidden", { status: 403 });

    await expect(validateSeaTableCredential(values, "bad-token", respond)).rejects.toMatchObject({
      status: 400,
      message: "Forbidden",
    });
  });

  it("extracts the message from a JSON error body", async () => {
    const payload = { error_message: "table not found" };

    await expect(getMetadata(baseFetcher(async () => Response.json(payload, { status: 404 })))).rejects.toMatchObject({
      status: 400,
      message: "table not found",
      details: payload,
    });
  });

  it("falls back to the upstream status for an empty error body", async () => {
    await expect(getMetadata(baseFetcher(async () => new Response("", { status: 429 })))).rejects.toMatchObject({
      status: 429,
      message: "SeaTable metadata/ failed with HTTP 429",
    });
  });

  it("rejects a successful response that is not JSON", async () => {
    await expect(getMetadata(baseFetcher(async () => new Response("<html></html>")))).rejects.toMatchObject({
      status: 502,
      message: "SeaTable returned invalid JSON for metadata/",
    });
  });

  it("maps network failures to 502", async () => {
    const respond = async () => {
      throw new TypeError("fetch failed");
    };
    const expected = { status: 502, message: "SeaTable request failed: fetch failed" };

    await expect(createSeaTableContext(values, "api-token", respond)).rejects.toMatchObject(expected);
    await expect(getMetadata(baseFetcher(respond))).rejects.toMatchObject(expected);
  });

  it("maps a caller abort to 504", async () => {
    const expected = { status: 504, message: "SeaTable request timed out" };
    const tokenCall = new AbortController();
    const baseCall = new AbortController();

    await expect(
      createSeaTableContext(
        values,
        "api-token",
        stall(() => tokenCall.abort()),
        tokenCall.signal,
      ),
    ).rejects.toMatchObject(expected);
    await expect(getMetadata(baseFetcher(stall(() => baseCall.abort())), baseCall.signal)).rejects.toMatchObject(
      expected,
    );
  });

  it.each([200, 500])("maps a caller abort while a %i body is read to 504", async (status) => {
    const controller = new AbortController();
    const fetcher = baseFetcher(async () => abortingBody(controller, status));

    await expect(getMetadata(fetcher, controller.signal)).rejects.toMatchObject({
      status: 504,
      message: "SeaTable request timed out",
    });
  });

  it("times out a stalled request", async () => {
    vi.useFakeTimers();
    const assertion = expect(createSeaTableContext(values, "api-token", stall())).rejects.toMatchObject({
      status: 504,
      message: "SeaTable request timed out",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });
});
