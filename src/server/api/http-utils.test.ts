import type { Context } from "hono";

import { describe, expect, it } from "vitest";
import { defaultMaxJsonBodyBytes, HttpRequestError, readJsonBody } from "./http-utils.ts";

describe("readJsonBody", () => {
  it("decodes a multibyte JSON body split across chunks at the size limit", async () => {
    const encoded = new TextEncoder().encode('{"name":"你好"}');
    const splitAt = encoded.indexOf(0xe5) + 1;
    const request = jsonStreamRequest([encoded.slice(0, splitAt), encoded.slice(splitAt)], true);

    await expect(readJsonBody(contextFor(request), encoded.byteLength)).resolves.toEqual({ name: "你好" });
  });

  it("cancels a chunked request as soon as it exceeds the size limit", async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const request = jsonStreamRequest([encoder.encode('{"name":'), encoder.encode('"too large"}')], false, () => {
      cancelled = true;
    });

    await expect(readJsonBody(contextFor(request), 10)).rejects.toMatchObject({
      code: "payload_too_large",
      status: 413,
    } satisfies Partial<HttpRequestError>);
    expect(cancelled).toBe(true);
  });

  it("enforces the default body limit when maxBytes is omitted", async () => {
    const oversized = new TextEncoder().encode(JSON.stringify({ data: "a".repeat(defaultMaxJsonBodyBytes) }));
    let cancelled = false;
    const request = jsonStreamRequest([oversized], false, () => {
      cancelled = true;
    });

    await expect(readJsonBody(contextFor(request))).rejects.toMatchObject({
      code: "payload_too_large",
      status: 413,
    } satisfies Partial<HttpRequestError>);
    expect(cancelled).toBe(true);
  });

  it("cancels reading and propagates the abort reason when the request signal aborts", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const request = new Request("http://localhost/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: new ReadableStream({
        start() {
          queueMicrotask(() => controller.abort(new DOMException("aborted", "AbortError")));
        },
        cancel() {
          cancelled = true;
        },
      }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    await expect(readJsonBody(contextFor(request))).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toBe(true);
  });
});

function jsonStreamRequest(chunks: Uint8Array[], close: boolean, onCancel?: () => void): Request {
  return new Request("http://localhost/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        if (close) {
          controller.close();
        }
      },
      cancel() {
        onCancel?.();
      },
    }),
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

function contextFor(request: Request): Context {
  return {
    req: {
      header(name: string) {
        return request.headers.get(name) ?? undefined;
      },
      raw: request,
    },
  } as Context;
}
