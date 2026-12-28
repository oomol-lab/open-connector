import type { GitRemote } from "../../providers/provider-git.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { forwardGit, parseGitRequest } from "./smart-http.ts";

const repository = "team/subgroup/project";
const base = `https://gateway.example/v1/git/gitlab/connection/${repository}.git`;
const discovery = `${base}/info/refs?service=git-upload-pack`;
const advertisement = "application/x-git-upload-pack-advertisement";

function remote(fetcher: typeof fetch): GitRemote {
  return { url: new URL(`https://git.example/prefix/${repository}.git`), authorization: "Basic upstream", fetcher };
}

describe("Git Smart HTTP", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps nested namespaces and forwards only protocol headers and provider credentials", async () => {
    const request = new Request(discovery, {
      headers: { "authorization": "Bearer client", "cookie": "private", "git-protocol": "version=2" },
    });
    const git = parseGitRequest(request, repository + ".git", "info/refs");
    const response = await forwardGit(
      request,
      git,
      remote(async (url, init) => {
        expect(String(url)).toBe(`https://git.example/prefix/${repository}.git/info/refs?service=git-upload-pack`);
        expect(init?.redirect).toBe("manual");
        const headers = new Headers(init?.headers);
        expect(headers.has("cookie")).toBe(false);
        expect(headers.get("authorization")).toBe("Basic upstream");
        expect(headers.get("git-protocol")).toBe("version=2");
        return new Response("0000", {
          headers: { "content-type": advertisement.toUpperCase(), "set-cookie": "secret" },
        });
      }),
    );
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("0000");
  });

  it("rejects ambiguous discovery services", () => {
    const request = new Request(discovery + "&service=git-receive-pack");
    expect(() => parseGitRequest(request, repository + ".git", "info/refs")).toThrow();
  });

  it("rejects a mismatched RPC type and an oversized request before dispatch", () => {
    const headers = new Headers({ "content-type": "application/x-git-receive-pack-request" });
    const parse = () =>
      parseGitRequest(
        new Request(base + "/git-upload-pack", { method: "POST", headers, body: "0000" }),
        repository + ".git",
        "git-upload-pack",
      );
    expect(parse).toThrow();
    headers.set("content-type", "application/x-git-upload-pack-request");
    headers.set("content-length", String(1024 ** 3 + 1));
    expect(parse).toThrow("transfer limit");
  });

  it.each([200, 301, 403])("drops unexpected upstream bodies and headers for HTTP %i", async (code) => {
    const request = new Request(discovery);
    const response = await forwardGit(
      request,
      parseGitRequest(request, repository + ".git", "info/refs"),
      remote(
        async () =>
          new Response("secret", {
            status: code,
            headers: { "location": "https://git.example/other", "www-authenticate": "Basic" },
          }),
      ),
    );
    expect(response.status).toBe(code === 403 ? 403 : 502);
    expect(response.headers.has("location")).toBe(false);
    expect(response.headers.has("www-authenticate")).toBe(false);
    expect(response.body).toBeNull();
  });

  it.each(["forbidden", "throw"])("cancels an unread push when the upstream fails (%s)", async (failure) => {
    const cancel = vi.fn();
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: { "content-type": "Application/X-Git-Receive-Pack-Request" },
      duplex: "half",
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(1));
        },
        cancel,
      }),
    };
    const request = new Request(base + "/git-receive-pack", init);
    const git = parseGitRequest(request, repository + ".git", "git-receive-pack");
    const error = new Error("Upstream unavailable");
    const result = forwardGit(
      request,
      git,
      remote(async () => {
        if (failure === "throw") throw error;
        return new Response(null, { status: 403 });
      }),
    );
    if (failure === "throw") await expect(result).rejects.toBe(error);
    else expect((await result).status).toBe(403);
    await vi.waitFor(() => expect(request.body?.locked).toBe(false));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(["disconnect", "idle", "cancel"])("cancels an open upstream stream on %s", async (reason) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const request = new Request(discovery, { signal: controller.signal });
    const cancel = vi.fn();
    const response = await forwardGit(
      request,
      parseGitRequest(request, repository + ".git", "info/refs"),
      remote(async () => new Response(new ReadableStream({ cancel }), { headers: { "content-type": advertisement } })),
    );
    if (reason === "cancel") await response.body?.cancel();
    else {
      const rejected = expect(response.text()).rejects.toThrow();
      if (reason === "idle") await vi.advanceTimersByTimeAsync(120_001);
      else controller.abort();
      await rejected;
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
