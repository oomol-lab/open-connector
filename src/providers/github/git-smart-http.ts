import type { ExecutionContext } from "../../core/types.ts";

import { basicAuthorizationHeader, createProviderFetch } from "../provider-runtime.ts";
import { resolveGitHubAccessToken } from "./executors.ts";

export const gitTransferLimit: number = 1024 * 1024 * 1024;
export const gitIdleTimeoutMs = 120_000;
interface GitTarget {
  path: string;
  service: string;
  discovery: boolean;
}

/** Select only the two Git RPCs and their matching advertisement. No arbitrary URL or query is forwarded. */
export function matchGitRequest(
  request: Request,
  owner: string,
  repo: string,
  operation: string,
): GitTarget | undefined {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/.test(owner) ||
    !/^[\w.-]{1,100}\.git$/.test(repo) ||
    ["..git", "...git"].includes(repo)
  )
    return;
  const url = new URL(request.url);
  const discovery = operation === "info/refs";
  const service = discovery ? url.searchParams.get("service") : operation;
  if (service !== "git-upload-pack" && service !== "git-receive-pack") return;
  if (
    discovery
      ? request.method !== "GET" || url.search !== `?service=${service}`
      : request.method !== "POST" ||
        url.search ||
        request.headers.get("content-type") !== `application/x-${service}-request` ||
        !["gzip", null].includes(request.headers.get("content-encoding")) ||
        !request.body
  )
    return;
  return { service, discovery, path: `/${owner}/${repo}/${operation}${discovery ? `?service=${service}` : ""}` };
}

function limitStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onOverflow: () => void,
  onChunk: () => void,
): ReadableStream<Uint8Array> {
  let count = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        count += chunk.byteLength;
        if (count > gitTransferLimit) {
          onOverflow();
          throw new Error("Git transfer exceeds limit");
        }
        onChunk();
        controller.enqueue(chunk);
      },
    }),
    { signal },
  );
}

/** A renamed repository answers discovery with its new address. Only another GitHub repository is accepted. */
function renamedRepository(response: Response, service: string): string | undefined {
  const location = response.headers.get("location") ?? "";
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9_-]{0,38})\/([\w.-]{1,100}?)(?:\.git)?\/info\/refs\?service=([a-z-]+)$/.exec(
      location,
    );
  if (!match || match[3] !== service || [".", ".."].includes(match[2]!)) return undefined;
  return `/${match[1]}/${match[2]}.git/info/refs?service=${service}`;
}

/** Binary Git packet lines and pack streams must not pass through the JSON API proxy. */
export async function forwardGit(
  request: Request,
  target: GitTarget,
  context: ExecutionContext,
  gatewayPath = "",
): Promise<Response> {
  const transport = createProviderFetch({ skipDnsValidation: true });
  const overflow = new AbortController();
  const idle = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const active = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(new DOMException("Git transfer stalled", "TimeoutError")), gitIdleTimeoutMs);
  };
  const deadline = AbortSignal.any([context.signal ?? request.signal, overflow.signal, idle.signal]);
  deadline.addEventListener("abort", () => clearTimeout(timer), { once: true });
  deadline.throwIfAborted();
  const token = await resolveGitHubAccessToken({ ...context, signal: deadline }, transport);
  deadline.throwIfAborted();
  const type = `application/x-${target.service}-${target.discovery ? "advertisement" : "result"}`;
  const headers = new Headers({
    "authorization": basicAuthorizationHeader(`x-access-token:${token}`),
    "accept": type,
    "accept-encoding": "identity",
  });
  if (!target.discovery) headers.set("content-type", `application/x-${target.service}-request`);
  if (request.headers.get("content-encoding") === "gzip") headers.set("content-encoding", "gzip");
  const protocol = request.headers.get("git-protocol");
  if (protocol === "version=2" || protocol === "version=1") headers.set("git-protocol", protocol);
  const init: RequestInit & { duplex: "half" } = {
    method: request.method,
    redirect: "manual",
    headers,
    signal: deadline,
    duplex: "half",
    body:
      !target.discovery && request.body
        ? limitStream(request.body, deadline, () => overflow.abort(), active)
        : undefined,
  };
  active();
  let response: Response;
  try {
    response = await transport(`https://github.com${target.path}`, init);
  } catch (e) {
    clearTimeout(timer);
    if (overflow.signal.aborted) return new Response(null, { status: 413 });
    if (idle.signal.aborted) return new Response(null, { status: 504 });
    throw e;
  }
  const renamed =
    target.discovery && [301, 302, 307, 308].includes(response.status)
      ? renamedRepository(response, target.service)
      : undefined;
  if (renamed) {
    clearTimeout(timer);
    await response.body?.cancel();
    return new Response(null, {
      status: response.status,
      headers: { "location": gatewayPath + renamed, "cache-control": "no-store" },
    });
  }
  if (
    response.status !== 200 ||
    response.headers.get("content-type") !== type ||
    !response.body ||
    Number(response.headers.get("content-length")) > gitTransferLimit
  ) {
    clearTimeout(timer);
    await response.body?.cancel();
    return new Response(null, {
      status: response.status >= 300 && response.status <= 599 ? response.status : 502,
      headers: { "cache-control": "no-store" },
    });
  }
  const body = limitStream(response.body, deadline, () => overflow.abort(), active);
  return new Response(body.pipeThrough(new TransformStream({ flush: () => clearTimeout(timer) })), {
    headers: { "content-type": type, "cache-control": "no-store" },
  });
}
