import type { ProviderFetch } from "../provider-runtime.ts";

import { createHash } from "node:crypto";
import { optionalRecord, optionalString } from "../../core/cast.ts";
import {
  providerResponseError,
  ProviderRequestError,
  providerUserAgent,
  readProviderJsonBody,
  runProviderRequest,
} from "../provider-runtime.ts";

export const meituanApiOrigin = "https://mcp-open-cater.meituan.com";
export const meituanDefaultCity = "北京";
export const meituanTravelTimeoutMs = 120_000;

const meituanChannel = "meituan-developer";
const meituanAuthErrorPhrases = [
  "鉴权失败",
  "无效的访问令牌",
  "access token",
  "authorization failed",
  "unauthorized",
  "token无效",
  "访问令牌已过期",
];

export interface MeituanToolRequest {
  apiKey: string;
  fetcher: ProviderFetch;
  signal?: AbortSignal;
  path: string;
  label: string;
  body: Record<string, unknown>;
  timeoutMs?: number;
}

export async function callMeituanTool(request: MeituanToolRequest): Promise<{ content: string }> {
  return runProviderRequest(
    { signal: request.signal, label: request.label, timeoutMs: request.timeoutMs },
    async (signal) => {
      const response = await request.fetcher(new URL(request.path, meituanApiOrigin), {
        method: "POST",
        headers: {
          "accept": "application/json",
          "authorization": request.apiKey,
          "content-type": "application/json",
          "user-agent": providerUserAgent,
        },
        body: JSON.stringify({
          ...request.body,
          channel: meituanChannel,
        }),
        signal,
      });
      const payload = await readProviderJsonBody(response, {
        emptyBody: null,
        invalidJsonMessage: `${request.label} returned invalid JSON`,
      });
      if (!response.ok) {
        throw createMeituanError(response.status, payload, request.label);
      }

      return parseMeituanContent(payload, request.label);
    },
  );
}

function parseMeituanContent(payload: unknown, label: string): { content: string } {
  const record = optionalRecord(payload);
  const code = typeof record?.code === "number" ? record.code : undefined;
  if (code !== 0) {
    throw createMeituanError(code, payload, label);
  }

  const data = record?.data;
  const content =
    data === undefined || data === null
      ? undefined
      : typeof data === "string"
        ? optionalString(data)
        : JSON.stringify(data);
  if (!content) {
    throw providerResponseError(`${label} response did not include content`);
  }
  if (typeof data === "string" && isMeituanAuthErrorText(content)) {
    throw providerResponseError(content);
  }

  return { content };
}

function createMeituanError(statusOrCode: number | undefined, payload: unknown, label: string): ProviderRequestError {
  const message =
    extractMeituanErrorMessage(payload) ??
    (statusOrCode === undefined ? `${label} request failed` : `${label} request failed with code ${statusOrCode}`);

  if (statusOrCode === 429 || statusOrCode === 509 || statusOrCode === 50200) {
    return new ProviderRequestError(429, message, payload);
  }
  if (statusOrCode === 403 || statusOrCode === 4) {
    return new ProviderRequestError(502, message, payload);
  }
  if (statusOrCode === 401 || hasMeituanAuthError(payload)) {
    return new ProviderRequestError(401, message, payload);
  }

  return new ProviderRequestError(502, message, payload);
}

function extractMeituanErrorMessage(payload: unknown): string | undefined {
  if (typeof payload === "string") {
    return optionalString(payload);
  }

  const record = optionalRecord(payload);
  const errorInfo = optionalRecord(record?.errorInfo);
  return (
    optionalString(record?.msg) ??
    optionalString(record?.data) ??
    optionalString(errorInfo?.reason) ??
    optionalString(errorInfo?.message)
  );
}

function isMeituanAuthErrorText(content: string) {
  const normalized = content.toLowerCase();
  return (
    normalized === "无效的访问令牌，请重新创建 token" ||
    meituanAuthErrorPhrases.some((phrase) => phrase !== "access token" && normalized === phrase)
  );
}

function isMeituanAuthErrorMessage(message: string): boolean {
  const normalizedMessage = message.toLowerCase();
  return meituanAuthErrorPhrases.some((phrase) => normalizedMessage.includes(phrase));
}

function hasMeituanAuthError(payload: unknown): boolean {
  if (typeof payload === "string") {
    return isMeituanAuthErrorMessage(payload);
  }

  const record = optionalRecord(payload);
  const errorInfo = optionalRecord(record?.errorInfo);
  return [
    optionalString(record?.msg),
    optionalString(record?.data),
    optionalString(errorInfo?.reason),
    optionalString(errorInfo?.message),
  ].some((message) => message !== undefined && isMeituanAuthErrorMessage(message));
}

export function hashMeituanToken(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
}
