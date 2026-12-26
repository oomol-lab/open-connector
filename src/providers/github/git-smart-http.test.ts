import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, expect, it, vi } from "vitest";
import { gitIdleTimeoutMs, gitTransferLimit, prepareGitStream } from "./git-smart-http.ts";
const context: ExecutionContext = {
  getCredential: async () => ({
    authType: "api_key",
    apiKey: "synthetic-token",
    values: {},
    metadata: {},
    profile: { accountId: "fixture", displayName: "fixture", grantedScopes: [] },
  }),
};
const url = "https://oc.example/";
const rpc = "git-receive-pack";
const headers = { "content-type": `application/x-${rpc}-request` };
const advertisement = new Request(url + "info/refs?service=git-upload-pack");
const discoveryPath = "/acme/demo.git/info/refs?service=git-upload-pack";
function prepare(request: Request, path: string) {
  const { method, headers, body, signal } = request;
  return prepareGitStream({ method, headers, body, signal, path, gatewayPath: "/gw" });
}
function send(request: Request, ctx = context) {
  const transfer = prepare(request, request.method === "POST" ? `/acme/demo.git/${rpc}` : discoveryPath);
  if (typeof transfer === "number") throw new Error(`Unexpected status ${transfer}`);
  return transfer.send(ctx);
}
afterEach(() => vi.unstubAllGlobals());
function oversized(): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  return new ReadableStream({
    pull(c) {
      c.enqueue(chunk);
      if (++sent > gitTransferLimit / chunk.byteLength) c.close();
    },
  });
}
it.each([
  "/user/demo.git/objects/pack",
  "/user/../demo.git/info/refs?service=git-upload-pack",
  "/user/else/demo.git/info/refs?service=git-upload-pack",
  "/user/demo/info/refs?service=git-upload-pack",
  "/user/..git/info/refs?service=git-upload-pack",
  "/user/...git/info/refs?service=git-upload-pack",
  "/user/a%2Fb.git/info/refs?service=git-upload-pack",
  `${discoveryPath}&extra=1`,
  `${discoveryPath}&service=git-receive-pack`,
  "/user/demo.git/git-receive-pack",
])("rejects ambiguous or non-protocol target %s", (path) => expect(prepare(advertisement, path)).toBe(400));
it("rejects non-Git payloads", () =>
  expect(prepare(new Request(url, { method: "POST", body: "text" }), `/acme/demo.git/${rpc}`)).toBe(400));
it("rejects an oversized declaration before preparing an authenticated transfer", () => {
  const request = new Request(url, {
    method: "POST",
    headers: { ...headers, "content-length": String(gitTransferLimit + 1) },
    body: "0000",
  });
  expect(prepare(request, `/acme/demo.git/${rpc}`)).toBe(413);
});
it("rejects a chunked upload as soon as the stream exceeds its byte budget", async () => {
  const init: RequestInit & { duplex: "half" } = { method: "POST", headers, body: oversized(), duplex: "half" };
  const request = new Request(url, init);
  let forwarded = 0;
  vi.stubGlobal("fetch", async (_input: unknown, i: RequestInit) => {
    const r = (i.body as ReadableStream<Uint8Array>).getReader();
    while (true) {
      const b = await r.read();
      if (b.done) break;
      forwarded += b.value.byteLength;
    }
    throw new Error("unexpected complete request");
  });
  expect((await send(request)).status).toBe(413);
  expect(forwarded).toBe(gitTransferLimit);
});
it("cuts a chunked upstream response before any over-budget byte reaches the client", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(oversized(), { headers: { "content-type": "application/x-git-upload-pack-advertisement" } }),
  );
  const response = await send(advertisement);
  const reader = response.body!.getReader();
  let total = 0;
  await expect(
    (async () => {
      for (;;) {
        const b = await reader.read();
        if (b.done) return;
        total += b.value.byteLength;
      }
    })(),
  ).rejects.toThrow();
  expect(total).toBeLessThanOrEqual(gitTransferLimit);
});
it("keeps the request deadline active after upstream headers arrive", async () => {
  const control = new AbortController();
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(new ReadableStream(), {
        headers: { "content-type": "application/x-git-upload-pack-advertisement" },
      }),
  );
  const response = await send(advertisement, { ...context, signal: control.signal });
  const read = response.body!.getReader().read();
  control.abort(new DOMException("Deadline exceeded", "TimeoutError"));
  await expect(read).rejects.toThrow("Deadline exceeded");
});
it("forwards a compressed request unchanged", async () => {
  const request = new Request(url, {
    method: "POST",
    body: new Uint8Array([31, 139, 8]),
    headers: { ...headers, "content-encoding": "gzip" },
  });
  const transport = vi.fn(async (_input: unknown, init: RequestInit) => {
    expect(new Headers(init.headers).get("content-encoding")).toBe("gzip");
    return new Response("ok", { headers: { "content-type": `application/x-${rpc}-result` } });
  });
  vi.stubGlobal("fetch", transport);
  expect(await (await send(request)).text()).toBe("ok");
  expect(transport).toHaveBeenCalledOnce();
});
it.each([
  [
    "https://github.com/new/name.git/info/refs?service=git-upload-pack",
    "/gw/new/name.git/info/refs?service=git-upload-pack",
  ],
  [
    "https://github.com/new/name/info/refs?service=git-upload-pack",
    "/gw/new/name.git/info/refs?service=git-upload-pack",
  ],
  ["https://github.com/new/name.git/info/refs?service=git-receive-pack", null],
  ["https://github.com.evil.example/new/name.git/info/refs?service=git-upload-pack", null],
  ["https://user@github.com/new/name.git/info/refs?service=git-upload-pack", null],
  ["https://github.com/login?return_to=x", null],
])("reports a rename but no other redirect: %s", async (location, expected) => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 301, headers: { location } }));
  const response = await send(advertisement);
  expect(response.status).toBe(301);
  expect(response.headers.get("location")).toBe(expected);
});
it("stops a silent transfer but not a slow one", async () => {
  vi.useFakeTimers();
  try {
    let push!: () => void;
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              push = () => c.enqueue(new Uint8Array(1));
            },
          }),
          { headers: { "content-type": "application/x-git-upload-pack-advertisement" } },
        ),
    );
    const reader = (await send(advertisement)).body!.getReader();
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(gitIdleTimeoutMs - 1000);
      push();
      expect((await reader.read()).done).toBe(false);
    }
    const last = expect(reader.read()).rejects.toThrow("stalled");
    await vi.advanceTimersByTimeAsync(gitIdleTimeoutMs + 1000);
    await last;
  } finally {
    vi.useRealTimers();
  }
});

it.each(["cancel", "error", "close"])("clears the response idle timer after %s", async (end) => {
  vi.useFakeTimers();
  try {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (end === "error") controller.error(new Error("upstream stopped"));
        if (end === "close") controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      async () => new Response(stream, { headers: { "content-type": "application/x-git-upload-pack-advertisement" } }),
    );
    const response = await send(advertisement);
    if (end === "cancel") await response.body!.cancel();
    else if (end === "error") await expect(response.text()).rejects.toThrow("upstream stopped");
    else await response.text();
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
