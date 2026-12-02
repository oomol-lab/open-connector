import type { OAuthProviderContext, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalRawString, optionalRecord } from "../../core/cast.ts";
import { ProviderRequestError, requiredInputString, runProviderRequest } from "../provider-runtime.ts";
export const contaAzulApiBaseUrl: "https://api-v2.contaazul.com" = "https://api-v2.contaazul.com";
export async function requestContaAzul(
  pathname: string,
  init: RequestInit,
  fetcher: typeof fetch,
  refreshingToken: boolean = false,
): Promise<unknown> {
  return runProviderRequest({ label: "Conta Azul" }, async (signal) => {
    const response = await fetcher(`${contaAzulApiBaseUrl}${pathname}`, { ...init, signal });
    return readContaAzulResponse(response, refreshingToken);
  });
}
export async function readContaAzulResponse(response: Response, refreshingToken: boolean = false): Promise<unknown> {
  const text = await response.text();
  let payload: unknown;
  if (text.trim()) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ProviderRequestError(
        response.ok ? 502 : response.status,
        "Conta Azul returned invalid JSON",
        undefined,
        "provider_error",
      );
    }
  }
  if (!response.ok) {
    const error = optionalRecord(payload);
    const code = optionalRawString(error?.error);
    const message =
      optionalRawString(error?.error_description) ?? optionalRawString(error?.message) ?? code ?? response.statusText;
    const subtype = optionalRawString(error?.error_subtype);
    const expired =
      refreshingToken &&
      code === "invalid_grant" &&
      (subtype === "access_revoked" || subtype === "invalid_refresh_token");
    throw new ProviderRequestError(
      response.status,
      `Conta Azul${subtype ? ` (${subtype})` : ""}: ${message}`,
      undefined,
      response.status === 429 ? "rate_limited" : expired ? "authorization_failed" : "provider_error",
    );
  }
  return payload ?? null;
}
export function requestBusinessApi(
  accessToken: string,
  method: string,
  pathname: string,
  fetcher: typeof fetch,
  body?: unknown,
  query?: Record<string, unknown>,
): Promise<unknown> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value == null) continue;
    if (Array.isArray(value)) {
      for (const item of value) search.append(key, String(item));
    } else {
      search.set(key, String(value));
    }
  }
  const suffix = search.size ? `?${search}` : "";
  return requestContaAzul(
    `${pathname}${suffix}`,
    {
      method,
      headers: {
        "authorization": `Bearer ${accessToken}`,
        "accept": "application/json",
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    fetcher,
  );
}
export type ContaAzulActionHandler = ProviderRuntimeHandler<OAuthProviderContext>;
export function encodeContaAzulId(value: unknown, fieldName: string): string {
  const id = requiredInputString(value, fieldName);
  if (id === "." || id === "..")
    throw new ProviderRequestError(400, `${fieldName} must identify a resource`, undefined, "invalid_input");
  return encodeURIComponent(id);
}
