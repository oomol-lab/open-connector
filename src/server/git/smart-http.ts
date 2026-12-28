import type { GitRemote } from "../../providers/provider-git.ts";

import { ExecutionError } from "../../core/execution-error.ts";

const repositorySuffix = ".git";
const transferLimit = 1024 ** 3;
const idleTimeoutMs = 120_000;

// Match the same unescaped path in grants and on the wire. A namespace may contain subgroups.
export const gitRepositoryPattern: RegExp = /^(?:(?!\.{1,2}\/)[\w.-]+\/)+(?!\.{1,2}$)[\w.-]+$/;

interface GitRequest {
  access: "read" | "write";
  repository: string;
  rpc: "git-upload-pack" | "git-receive-pack";
  discovery: boolean;
}

export function parseGitRequest(request: Request, path: string, endpoint: string): GitRequest {
  const url = new URL(request.url);
  // Hono decodes route parameters. Reject aliases such as team%2Frepo.git before matching grants.
  const repository = path.slice(0, -repositorySuffix.length);
  if (
    !path.endsWith(repositorySuffix) ||
    !gitRepositoryPattern.test(repository) ||
    !url.pathname.endsWith(`/${path}/${endpoint}`)
  ) {
    throw new ExecutionError("invalid_input", "Invalid Git repository path.");
  }
  const discovery = endpoint === "info/refs";
  const rpc = discovery ? url.searchParams.get("service") : endpoint;
  if (rpc !== "git-upload-pack" && rpc !== "git-receive-pack") {
    throw new ExecutionError("invalid_input", "Unknown Git service.");
  }
  if (discovery) {
    if (request.method !== "GET" || url.search !== `?service=${rpc}`) {
      throw new ExecutionError("invalid_input", "Invalid Git discovery request.");
    }
  } else if (
    request.method !== "POST" ||
    url.search ||
    !request.body ||
    request.headers.get("content-type")?.toLowerCase() !== `application/x-${rpc}-request` ||
    ![null, "gzip"].includes(request.headers.get("content-encoding"))
  ) {
    throw new ExecutionError("invalid_input", "Invalid Git RPC request.");
  }
  if (Number(request.headers.get("content-length")) > transferLimit) {
    throw new ExecutionError("request_too_large", "Git request exceeds transfer limit.", "too_large");
  }
  // GET info/refs?service=git-receive-pack starts a push. Conversely, a
  // POST to git-upload-pack fetches objects and only requires read access.
  const access = rpc === "git-upload-pack" ? "read" : "write";
  return { repository, rpc, discovery, access };
}

/** One idle deadline shared by both directions. Each stream has an independent byte budget. */
class GitTransfer {
  private readonly started = performance.now();
  private readonly bytes = { upload: 0, download: 0 };
  private readonly onFinish?: (metrics: GitTransferMetrics) => void;
  private readonly controller = new AbortController();
  readonly signal: AbortSignal;
  upstreamStatus?: number;
  upstreamContentType?: string;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(signal: AbortSignal, onFinish?: (metrics: GitTransferMetrics) => void) {
    this.onFinish = onFinish;
    this.signal = AbortSignal.any([signal, this.controller.signal]);
    this.signal.throwIfAborted();
    this.signal.addEventListener("abort", () => this.finish(), { once: true });
    this.touch();
  }

  private touch(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => this.abort(new ExecutionError("timeout", "Git transfer stalled.", "timeout")),
      idleTimeoutMs,
    );
  }

  abort(reason?: unknown): void {
    this.controller.abort(reason);
  }

  private finish(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.onFinish?.({
      uploadedBytes: this.bytes.upload,
      downloadedBytes: this.bytes.download,
      elapsedMs: Math.round(performance.now() - this.started),
      aborted: this.signal.aborted,
      upstreamStatus: this.upstreamStatus,
      upstreamContentType: this.upstreamContentType,
    });
  }

  stream(body: ReadableStream<Uint8Array>, direction: "upload" | "download"): ReadableStream<Uint8Array> {
    this.signal.throwIfAborted();
    const stream = new TransformStream<Uint8Array, Uint8Array>({
      start: (writer) => {
        // A server can reject a push before reading the first chunk. Aborting pipeTo
        // alone waits for that pending write, so fail the transform to unblock it.
        this.signal.addEventListener("abort", () => writer.error(this.signal.reason), { once: true });
      },
      transform: (chunk, writer) => {
        this.bytes[direction] += chunk.byteLength;
        if (this.bytes[direction] > transferLimit) {
          const error = new ExecutionError("transfer_too_large", "Git transfer exceeds limit.", "too_large");
          this.abort(error);
          throw error;
        }
        this.touch();
        writer.enqueue(chunk);
      },
    });
    const complete = body.pipeTo(stream.writable);
    void complete.then(
      () => {
        if (direction === "download") this.finish();
      },
      (reason) => this.abort(reason),
    );
    return stream.readable;
  }
}

interface GitTransferMetrics {
  uploadedBytes: number;
  downloadedBytes: number;
  elapsedMs: number;
  aborted: boolean;
  upstreamStatus?: number;
  upstreamContentType?: string;
}

export async function forwardGit(
  request: Request,
  git: GitRequest,
  remote: GitRemote,
  onFinish?: (metrics: GitTransferMetrics) => void,
): Promise<Response> {
  const { rpc, discovery } = git;
  const type = `application/x-${rpc}-${discovery ? "advertisement" : "result"}`;
  const headers = new Headers({ "authorization": remote.authorization, "accept": type, "accept-encoding": "identity" });
  if (!discovery) {
    headers.set("content-type", `application/x-${rpc}-request`);
    if (request.headers.get("content-encoding") === "gzip") headers.set("content-encoding", "gzip");
  }
  const protocol = request.headers.get("git-protocol");
  if (protocol === "version=2" || protocol === "version=1") headers.set("git-protocol", protocol);
  const endpoint = discovery ? `info/refs?service=${rpc}` : rpc;
  const transfer = new GitTransfer(request.signal, onFinish);
  try {
    const init: RequestInit & { duplex: "half" } = {
      method: request.method,
      headers,
      redirect: "manual",
      duplex: "half",
      signal: transfer.signal,
      body: request.body ? transfer.stream(request.body, "upload") : undefined,
    };
    const response = await remote.fetcher(`${remote.url.href}/${endpoint}`, init);
    transfer.upstreamStatus = response.status;
    transfer.upstreamContentType = response.headers.get("content-type")?.toLowerCase();
    if (
      response.status !== 200 ||
      !response.body ||
      transfer.upstreamContentType !== type ||
      Number(response.headers.get("content-length")) > transferLimit
    ) {
      // Keep the upstream status even if discarding its body fails.
      void response.body?.cancel().catch(() => {});
      transfer.abort();
      return new Response(null, {
        status: response.status >= 400 ? response.status : 502,
        headers: { "cache-control": "no-store" },
      });
    }
    return new Response(transfer.stream(response.body, "download"), {
      headers: { "content-type": type, "cache-control": "no-store" },
    });
  } catch (error) {
    transfer.abort(error);
    throw transfer.signal.reason;
  }
}
