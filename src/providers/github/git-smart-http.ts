import type { ExecutionContext, ProviderProxyExecutor, ProxyStreamRequest } from "../../core/types.ts";

import { basicAuthorizationHeader, createProviderFetch } from "../provider-runtime.ts";
import { resolveGitHubAccessToken } from "./access-token.ts";

export const gitTransferLimit: number = 1024 * 1024 * 1024;
export const gitIdleTimeoutMs = 120_000;
export const prepareGitStream: NonNullable<ProviderProxyExecutor["prepareStream"]> = (request) => {
  const { path, method, headers, body } = request;
  const match =
    /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/(?!\.{1,2}\.git\/)[\w.-]{1,100}\.git\/(info\/refs\?service=)?(git-upload-pack|git-receive-pack)$/.exec(
      path,
    );
  if (!match) return 400;
  const discovery = Boolean(match[1]);
  const service = match[2];
  if (service !== "git-upload-pack" && service !== "git-receive-pack") return 400;
  if (
    discovery
      ? method !== "GET"
      : method !== "POST" ||
        !body ||
        headers.get("content-type") !== `application/x-${service}-request` ||
        !["gzip", null].includes(headers.get("content-encoding"))
  )
    return 400;
  if (Number(headers.get("content-length")) > gitTransferLimit) return 413;
  return {
    access: service === "git-receive-pack" ? "write" : "read",
    send: (context) => forwardGit(request, service, discovery, context),
  };
};

function limitStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onOverflow: () => void,
  onChunk: () => void,
  settled?: () => void,
): ReadableStream<Uint8Array> {
  let count = 0;
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      count += chunk.byteLength;
      if (count > gitTransferLimit) {
        onOverflow();
        throw new Error("Git transfer exceeds limit");
      }
      onChunk();
      controller.enqueue(chunk);
    },
  });
  const transfer = body.pipeTo(stream.writable, { signal });
  const finish = () => settled?.();
  void transfer.then(finish, finish);
  return stream.readable;
}

/** A renamed repository answers discovery with its new address. Only another GitHub repository is accepted. */
function parseGitDiscoveryRedirect(response: Response, service: string): string | undefined {
  const location = response.headers.get("location") ?? "";
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9_-]{0,38})\/([\w.-]{1,100}?)(?:\.git)?\/info\/refs\?service=([a-z-]+)$/.exec(
      location,
    );
  if (!match || match[3] !== service || [".", ".."].includes(match[2]!)) return undefined;
  return `/${match[1]}/${match[2]}.git/info/refs?service=${service}`;
}

/** Binary Git packet lines and pack streams must not pass through the JSON API proxy. */
async function forwardGit(
  request: ProxyStreamRequest,
  service: string,
  discovery: boolean,
  context: ExecutionContext,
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
  const type = `application/x-${service}-${discovery ? "advertisement" : "result"}`;
  const headers = new Headers({
    "authorization": basicAuthorizationHeader(`x-access-token:${token}`),
    "accept": type,
    "accept-encoding": "identity",
  });
  if (!discovery) headers.set("content-type", `application/x-${service}-request`);
  if (request.headers.get("content-encoding") === "gzip") headers.set("content-encoding", "gzip");
  const protocol = request.headers.get("git-protocol");
  if (protocol === "version=2" || protocol === "version=1") headers.set("git-protocol", protocol);
  const init: RequestInit & { duplex: "half" } = {
    method: request.method,
    redirect: "manual",
    headers,
    signal: deadline,
    duplex: "half",
    body: !discovery && request.body ? limitStream(request.body, deadline, () => overflow.abort(), active) : undefined,
  };
  active();
  let response: Response;
  try {
    response = await transport(`https://github.com${request.path}`, init);
  } catch (e) {
    clearTimeout(timer);
    if (overflow.signal.aborted) return new Response(null, { status: 413 });
    if (idle.signal.aborted) return new Response(null, { status: 504 });
    throw e;
  }
  const redirectPath =
    discovery && [301, 302, 307, 308].includes(response.status)
      ? parseGitDiscoveryRedirect(response, service)
      : undefined;
  if (redirectPath) {
    clearTimeout(timer);
    await response.body?.cancel();
    return new Response(null, {
      status: response.status,
      headers: { "location": request.gatewayPath + redirectPath, "cache-control": "no-store" },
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
  const body = limitStream(
    response.body,
    deadline,
    () => overflow.abort(),
    active,
    () => clearTimeout(timer),
  );
  return new Response(body, {
    headers: { "content-type": type, "cache-control": "no-store" },
  });
}
