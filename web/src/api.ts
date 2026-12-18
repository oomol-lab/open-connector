export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfter?: string | null,
    readonly code?: string,
    readonly reason?: string,
  ) {
    super(message);
  }
}

export async function apiGet<T>(path: string, bearerToken?: string): Promise<T> {
  const token = bearerToken?.trim();
  return request<T>(path, { headers: token ? { authorization: `Bearer ${token}` } : undefined });
}

export interface ConditionalResult<T> {
  value: T;
  etag?: string;
}

/**
 * GET that revalidates a copy the caller already holds. Resolves to `undefined` when the server
 * answers 304 for `etag`, so the caller keeps its copy and no body is downloaded or parsed.
 */
export async function apiGetIfChanged<T>(path: string, etag?: string): Promise<ConditionalResult<T> | undefined> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: etag ? { "if-none-match": etag } : undefined,
  });
  if (response.status === 304) return undefined;
  return { value: await readJson<T>(response), etag: response.headers.get("etag") ?? undefined };
}

export function apiPost<T = unknown>(path: string, body: unknown, headers?: Record<string, string>): Promise<T> {
  return send<T>("POST", path, body, headers);
}

export function apiPut<T = unknown>(path: string, body: unknown): Promise<T> {
  return send<T>("PUT", path, body);
}

export function apiPatch<T = unknown>(path: string, body: unknown): Promise<T> {
  return send<T>("PATCH", path, body);
}

export function apiDelete<T = unknown>(path: string): Promise<T> {
  return request<T>(path, { method: "DELETE" });
}

function send<T>(method: string, path: string, body: unknown, headers?: Record<string, string>): Promise<T> {
  return request<T>(path, {
    method,
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  return readJson<T>(await fetch(path, { credentials: "same-origin", ...init }));
}

async function readJson<T>(response: Response): Promise<T> {
  const payload = parseJson(await response.text());
  if (!response.ok) {
    throw new ApiError(
      response.status,
      errorMessage(payload) ?? `Request failed with ${response.status}`,
      response.headers.get("Retry-After"),
      errorField(payload, "code"),
      errorField(payload, "reason"),
    );
  }
  // A successful response whose body is not JSON means something rewrote it in
  // transit. Returning the failed parse as T would hand the caller a null typed
  // as the payload, and the first property read off it crashes far from the
  // cause; a compressing proxy did exactly that to the whole dashboard once.
  if (payload === undefined) {
    throw new ApiError(response.status, `Request succeeded with ${response.status} but the response body was not JSON`);
  }
  return payload as T;
}

function errorField(payload: unknown, field: "code" | "reason"): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  if ("error" in payload && payload.error && typeof payload.error === "object") {
    const value = (payload.error as Record<string, unknown>)[field];
    if (typeof value === "string") return value;
  }
  if (field === "code" && "errorCode" in payload && typeof payload.errorCode === "string") return payload.errorCode;
  return undefined;
}

/** Returns `undefined` for a body that is not JSON. `JSON.parse` never does. */
function parseJson(body: string): unknown {
  if (body === "") {
    return null;
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

function errorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") {
    return undefined;
  }
  if ("errorMessage" in payload && typeof payload.errorMessage === "string") {
    return payload.errorMessage;
  }
  if ("message" in payload && typeof payload.message === "string") {
    return payload.message;
  }
  if ("error" in payload && payload.error && typeof payload.error === "object") {
    const error = payload.error as { message?: unknown };
    return typeof error.message === "string" ? error.message : undefined;
  }
  return undefined;
}
