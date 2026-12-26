import type { AddressInfo } from "node:net";

import { serve } from "@hono/node-server";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { it, expect, vi } from "vitest";
import { createCustomCaFetch } from "../core/custom-ca-fetch.ts";
import { createConnectorRuntime } from "./connector-runtime.ts";
const exec = promisify(execFile);
it("streams real git clone, push and fetch over a scoped runtime route to a TLS git http-backend", async () => {
  const root = await mkdtemp(join(tmpdir(), "oc-smart-git-"));
  const repo = join(root, "acme", "demo.git");
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.com",
    GIT_COMMITTER_EMAIL: "fixture@example.com",
    LC_ALL: "C",
  };
  const git = async (args: string[]) => {
    try {
      return await exec("git", args, { cwd: root, env, timeout: 15000 });
    } catch (error) {
      throw new Error(`git failed: ${error instanceof Error && "stderr" in error ? String(error.stderr) : "unknown"}`);
    }
  };
  await mkdir(join(root, "catalog"));
  await cp(resolve(import.meta.dirname, "../../catalog/apps/github.json"), join(root, "catalog/github.json"));
  await git(["init", "--bare", "-b", "main", repo]);
  await git(["--git-dir", repo, "config", "http.receivepack", "true"]);
  await exec("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=localhost",
    "-addext",
    "subjectAltName=IP:127.0.0.1",
    "-keyout",
    join(root, "key"),
    "-out",
    join(root, "cert"),
  ]);
  const cert = await readFile(join(root, "cert"), "utf8");
  const tlsFetch = createCustomCaFetch(cert);
  let upstreamCalls = 0;
  const redirected = new Set<string>();
  const upstream = createServer({ cert, key: await readFile(join(root, "key")) }, (req, res) => {
    upstreamCalls++;
    if (req.headers.authorization !== "Basic " + Buffer.from("x-access-token:fixture-A").toString("base64")) {
      res.writeHead(401).end();
      return;
    }
    const url = new URL(req.url!, "https://localhost");
    if (url.pathname.startsWith("/old/")) {
      if (req.method !== "GET") return res.writeHead(404).end();
      redirected.add(url.search);
      return res.writeHead(301, { location: "https://github.com/acme/demo.git/info/refs" + url.search }).end();
    }
    const child = spawn("git", ["http-backend"], {
      env: {
        ...env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        REQUEST_METHOD: req.method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers["content-type"],
        HTTP_GIT_PROTOCOL: req.headers["git-protocol"]?.toString(),
        REMOTE_USER: "fixture",
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    child.stdout.on("data", (chunk: Buffer) => {
      if (res.headersSent) {
        res.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const i = head.indexOf("\r\n\r\n");
      if (i < 0) return;
      for (const line of head.subarray(0, i).toString().split("\r\n")) {
        const [name, ...v] = line.split(":");
        if (name === "Status") res.statusCode = parseInt(v.join(":"));
        else res.setHeader(name!, v.join(":").trim());
      }
      res.write(head.subarray(i + 4));
      head = Buffer.alloc(0);
    });
    child.on("close", () => res.end());
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const runtime = await createConnectorRuntime({
    dataDir: join(root, "state"),
    publicOrigin: "https://oc.example/connector",
    encryptionKey: "fixture-encryption-key",
    adminToken: "fixture-admin",
    assets: { catalogDir: join(root, "catalog"), migrationDirectory: resolve(import.meta.dirname, "../../migrations") },
  });
  const server = serve({ fetch: (r) => runtime.fetch(r), hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = (path: string, body: unknown) =>
    runtime.fetch(
      new Request("https://oc.example/connector" + path, {
        method: "POST",
        headers: { "content-type": "application/json", "authorization": "Bearer fixture-admin" },
        body: JSON.stringify(body),
      }),
    );
  try {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === "https://api.github.com" && url.pathname === "/user")
        return Response.json({ id: 1, login: "fixture" });
      if (url.origin !== "https://github.com") throw Error("unexpected upstream");
      return tlsFetch(
        `https://127.0.0.1:${(upstream.address() as AddressInfo).port}${url.pathname}${url.search}`,
        init,
      );
    });
    const connect = async (scope: string, key: string) => {
      const r = await api("/v1/connections/github/connect/api-key", { apiKey: key, scope });
      const result = await r.json();
      expect(r.status, result.error?.message ?? result.message).toBe(200);
      return result.data.id as string;
    };
    const id = await connect("alice", "fixture-A");
    const otherScope = await connect("bob", "fixture-B");
    const sibling = await connect("alice", "fixture-C");
    expect(sibling).not.toBe(id);
    const mint = async (proxies: string[], connections: string[]) => {
      const r = await api("/api/runtime-tokens", {
        name: "git fixture",
        scope: "alice",
        allowedActions: [],
        blockedActions: [],
        allowedProxies: proxies,
        allowedConnections: connections,
      });
      expect(r.status).toBe(200);
      return (await r.json()).token as string;
    };
    const token = await mint(["github", "github-git"], [id]);
    const path = (connection: string) => `/v1/git/github/${connection}/acme/demo.git`;
    const adv = (connection: string, t: string) =>
      runtime.fetch(
        new Request("https://oc.example/connector" + path(connection) + "/info/refs?service=git-upload-pack", {
          headers: { authorization: `Bearer ${t}` },
        }),
      );
    expect((await adv(id, await mint(["github"], [id]))).status).toBe(403);
    expect((await adv(id, await mint(["github", "github-git"], []))).status).toBe(403);
    expect((await adv(id, await mint(["github-git"], [id]))).status).toBe(403);
    expect((await adv(id, await mint(["*"], [id]))).status).toBe(403);
    expect((await adv(sibling, token)).status).toBe(403);
    expect((await adv(otherScope, token)).status).toBe(403);
    expect((await adv(otherScope, await mint(["github", "github-git"], [otherScope]))).status).toBe(404);
    expect(upstreamCalls).toBe(0);
    const writeToken = await mint(["github", "github-git", "github-git-push"], [id]);
    for (const restricted of [token, await mint(["*", "github-git"], [id])]) {
      for (const discovery of [true, false]) {
        const url =
          "https://oc.example/connector" +
          path(id) +
          (discovery ? "/info/refs?service=git-receive-pack" : "/git-receive-pack");
        const response = await runtime.fetch(
          new Request(url, {
            method: discovery ? "GET" : "POST",
            headers: {
              "authorization": `Bearer ${restricted}`,
              "content-type": "application/x-git-receive-pack-request",
            },
            body: discovery ? undefined : "0000",
          }),
        );
        expect(response.status).toBe(403);
      }
    }
    expect(upstreamCalls).toBe(0);
    const remote = base + "/connector" + path(id).replace("/acme/demo.git", "/old/former.git");
    const writeAuth = ["-c", `http.extraHeader=Authorization: Bearer ${writeToken}`];
    const auth = ["-c", `http.extraHeader=Authorization: Bearer ${token}`];
    await git([...auth, "clone", remote, "writer"]);
    const binary = randomBytes(256 * 1024);
    await writeFile(join(root, "writer", "blob"), binary);
    await git(["-C", "writer", "add", "blob"]);
    await git(["-C", "writer", "commit", "-m", "binary"]);
    await git([...writeAuth, "-C", "writer", "push", "origin", "HEAD:refs/heads/main"]);
    await git([...auth, "clone", remote, "reader"]);
    expect((await readFile(join(root, "reader", "blob"))).equals(binary)).toBe(true);
    await git(["-C", "writer", "commit", "--allow-empty", "-m", "next"]);
    await git([...writeAuth, "-C", "writer", "push", "origin", "HEAD:refs/heads/main"]);
    await git([...auth, "-C", "reader", "fetch", "origin"]);
    expect((await git(["-C", "reader", "rev-parse", "origin/main"])).stdout).toBe(
      (await git(["-C", "writer", "rev-parse", "HEAD"])).stdout,
    );
    expect(redirected).toEqual(new Set(["?service=git-upload-pack", "?service=git-receive-pack"]));
    const before = upstreamCalls;
    await expect(git([...auth, "-C", "writer", "push", "origin", "HEAD:refs/heads/denied"])).rejects.toThrow();
    expect(upstreamCalls).toBe(before);
  } finally {
    vi.unstubAllGlobals();
    server.close();
    upstream.closeAllConnections();
    upstream.close();
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
