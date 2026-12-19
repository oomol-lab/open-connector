import type { RuntimeStatus } from "./runtime-api.ts";
import type { Context } from "hono";

import { optionalString } from "../../core/cast.ts";

/** Default JSON request body limit applied when a route does not specify one. */
export const defaultMaxJsonBodyBytes: number = 1024 * 1024;

/**
 * Loose JSON body shape accepted by local HTTP handlers.
 */
export type JsonRequestBody = {
  input?: unknown;
  values?: Record<string, unknown>;
  clientId?: unknown;
  clientSecret?: unknown;
  requestedScopes?: unknown;
  extra?: unknown;
  [key: string]: unknown;
};

/**
 * Read an optional JSON object request body.
 *
 * Empty bodies and non-JSON requests resolve to an empty object. Malformed
 * JSON is rejected before route handlers can accidentally execute actions with
 * a damaged request body.
 */
export async function readJsonBody(
  context: Context,
  maxBytes: number = defaultMaxJsonBodyBytes,
): Promise<JsonRequestBody> {
  const contentType = context.req.header("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return {};
  }

  const signal = context.req.raw.signal;
  signal?.throwIfAborted();
  try {
    const contentLengthHeader = context.req.header("content-length");
    if (contentLengthHeader !== undefined) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength >= 0 && contentLength > maxBytes) {
        void context.req.raw.body?.cancel().catch(() => undefined);
        throw new HttpRequestError("payload_too_large", `Request body must not exceed ${maxBytes} bytes.`, 413);
      }
    }
    let text: string;
    if (!context.req.raw.body) {
      text = "";
    } else {
      const reader = context.req.raw.body.getReader();
      const abort = (): void => {
        void reader.cancel().catch(() => undefined);
      };
      signal?.addEventListener("abort", abort, { once: true });
      const decoder = new TextDecoder();
      let byteLength = 0;
      text = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          signal?.throwIfAborted();
          if (done) {
            break;
          }
          byteLength += value.byteLength;
          if (byteLength > maxBytes) {
            void reader.cancel().catch(() => undefined);
            throw new HttpRequestError("payload_too_large", `Request body must not exceed ${maxBytes} bytes.`, 413);
          }
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      } finally {
        signal?.removeEventListener("abort", abort);
        reader.releaseLock();
      }
    }
    const body = text ? (JSON.parse(text) as unknown) : {};
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpRequestError("invalid_json", "Request body must be a JSON object.");
    }
    return body as JsonRequestBody;
  } catch (error) {
    if (error instanceof HttpRequestError) {
      throw error;
    }
    if (signal?.aborted) {
      throw signal.reason ?? error;
    }
    throw new HttpRequestError("invalid_json", "Request body must be valid JSON.");
  }
}

/**
 * Write the standard JSON error envelope used by local HTTP routes.
 */
export function jsonError(context: Context, status: RuntimeStatus, code: string, message: string): Response {
  return context.json(
    {
      error: {
        code,
        message,
      },
    },
    status,
  );
}

/**
 * Write the standard not-found response.
 */
export function notFound(context: Context): Response {
  return jsonError(context, 404, "not_found", "Not found.");
}

/**
 * Write an unexpected server error without exposing stack traces.
 */
export function internalError(context: Context, _error: unknown): Response {
  return jsonError(context, 500, "internal_error", "Internal server error.");
}

export class HttpRequestError extends Error {
  readonly code: string;
  readonly status: RuntimeStatus;

  constructor(code: string, message: string, status: RuntimeStatus = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function readConnectionName(context: Context, body?: Record<string, unknown>): string | undefined {
  return (
    optionalString(body?.connectionName) ??
    optionalString(body?.alias) ??
    optionalString(context.req.header("x-oo-connector-alias")) ??
    optionalString(context.req.query("connectionName")) ??
    optionalString(context.req.query("alias"))
  );
}
