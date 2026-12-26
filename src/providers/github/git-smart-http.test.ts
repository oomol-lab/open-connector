import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, expect, it, vi } from "vitest";
import { forwardGit, gitIdleTimeoutMs, gitTransferLimit, matchGitRequest } from "./git-smart-http.ts";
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
  ["user", "demo.git", "objects/pack"],
  ["user", "../demo.git", "info/refs"],
  ["user/else", "demo.git", "info/refs"],
  ["user", "demo", "info/refs"],
])("rejects non-protocol target %s/%s/%s", (owner, repo, op) =>
  expect(matchGitRequest(advertisement, owner!, repo!, op!)).toBeUndefined(),
);
it("rejects ambiguous discovery and non-Git payloads", () => {
  for (const suffix of ["&extra=1", "&service=git-receive-pack"])
    expect(matchGitRequest(new Request(advertisement.url + suffix), "acme", "demo.git", "info/refs")).toBeUndefined();
  expect(matchGitRequest(new Request(url, { method: "POST", body: "text" }), "acme", "demo.git", rpc)).toBeUndefined();
});
it("rejects a chunked upload as soon as the stream exceeds its byte budget", async () => {
  const init: RequestInit & { duplex: "half" } = { method: "POST", headers, body: oversized(), duplex: "half" };
  const request = new Request(url, init);
  const target = matchGitRequest(request, "acme", "demo.git", rpc)!;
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
  expect((await forwardGit(request, target, context)).status).toBe(413);
  expect(forwarded).toBe(gitTransferLimit);
});
it("cuts a chunked upstream response before any over-budget byte reaches the client", async () => {
  const target = matchGitRequest(advertisement, "acme", "demo.git", "info/refs")!;
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(oversized(), { headers: { "content-type": "application/x-git-upload-pack-advertisement" } }),
  );
  const response = await forwardGit(advertisement, target, context);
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
  const target = matchGitRequest(advertisement, "acme", "demo.git", "info/refs")!;
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(new ReadableStream(), {
        headers: { "content-type": "application/x-git-upload-pack-advertisement" },
      }),
  );
  const response = await forwardGit(advertisement, target, { ...context, signal: control.signal });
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
  const target = matchGitRequest(request, "acme", "demo.git", rpc)!;
  const transport = vi.fn(async (_input: unknown, init: RequestInit) => {
    expect(new Headers(init.headers).get("content-encoding")).toBe("gzip");
    return new Response("ok", { headers: { "content-type": `application/x-${rpc}-result` } });
  });
  vi.stubGlobal("fetch", transport);
  expect(await (await forwardGit(request, target, context)).text()).toBe("ok");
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
  const target = matchGitRequest(advertisement, "acme", "demo.git", "info/refs")!;
  vi.stubGlobal("fetch", async () => new Response(null, { status: 301, headers: { location } }));
  const response = await forwardGit(advertisement, target, context, "/gw");
  expect(response.status).toBe(301);
  expect(response.headers.get("location")).toBe(expected);
});
it("stops a silent transfer but not a slow one", async () => {
  vi.useFakeTimers();
  try {
    const target = matchGitRequest(advertisement, "acme", "demo.git", "info/refs")!;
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
    const reader = (await forwardGit(advertisement, target, context)).body!.getReader();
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
