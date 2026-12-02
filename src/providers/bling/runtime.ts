import type { BlingOperation } from "./operations.ts";

import { optionalRawString, optionalRecord } from "../../core/cast.ts";
import { ProviderRequestError, runProviderRequest } from "../provider-runtime.ts";
import { pathKeys } from "./operations.ts";
export const blingApiBaseUrl: "https://api.bling.com.br/Api/v3" = "https://api.bling.com.br/Api/v3";
export const blingHeaders: { "accept": string; "enable-jwt": string } = {
  "accept": "application/json",
  "enable-jwt": "1",
};
export function requestBling(pathname: string, init: RequestInit, fetcher: typeof fetch): Promise<unknown> {
  return runProviderRequest({ label: "Bling", signal: init.signal ?? undefined }, async (signal) => {
    const response = await fetcher(`${blingApiBaseUrl}${pathname}`, {
      ...init,
      signal,
      redirect: "manual",
    });
    const text = await response.text();
    let payload: unknown = null;
    if (text.trim()) {
      try {
        payload = JSON.parse(text);
      } catch {
        throw new ProviderRequestError(
          response.ok ? 502 : response.status,
          "Bling returned invalid JSON",
          undefined,
          "provider_error",
        );
      }
    }
    if (!response.ok) {
      const root = optionalRecord(payload);
      const error = optionalRecord(root?.error);
      const code = optionalRawString(error?.type) ?? optionalRawString(root?.error);
      const message =
        optionalRawString(error?.description) ??
        optionalRawString(error?.message) ??
        optionalRawString(root?.error_description) ??
        optionalRawString(root?.message) ??
        response.statusText;
      const details = Array.isArray(error?.fields)
        ? error.fields
            .map((field) => {
              const entry = optionalRecord(field);
              return [
                optionalRawString(entry?.element),
                optionalRawString(entry?.msg) ?? optionalRawString(entry?.message),
              ]
                .filter(Boolean)
                .join(": ");
            })
            .filter(Boolean)
            .join("; ")
        : "";
      throw new ProviderRequestError(
        response.status,
        `Bling${code ? ` (${code})` : ""}: ${message}${details ? `; ${details}` : ""}`,
        undefined,
        code === "invalid_token"
          ? "authorization_failed"
          : code === "insufficient_scope"
            ? "authorization_failed"
            : response.status === 429
              ? "rate_limited"
              : "provider_error",
      );
    }
    return payload;
  });
}
export function buildBlingRequest(
  operation: BlingOperation,
  input: Record<string, unknown>,
  accessToken: string,
): {
  pathname: string;
  init: {
    method: "PUT" | "GET" | "POST" | "PATCH" | "DELETE";
    headers: { "authorization": string; "content-type": string; "accept": string; "enable-jwt": string };
    body: string | undefined;
  };
} {
  let pathname = operation.path;
  for (const key of pathKeys(pathname)) {
    const value = String(input[key]);
    if (value === "." || value === "..")
      throw new ProviderRequestError(400, `${key} must identify a resource`, undefined, "invalid_input");
    pathname = pathname.replace(`{${key}}`, encodeURIComponent(value));
  }
  const search = new URLSearchParams();
  for (const key of Object.keys(operation.query ?? {})) {
    const value = input[key];
    if (value == null) continue;
    if (Array.isArray(value)) {
      const plainArrayKey =
        (operation.name === "list_accounting_accounts" && key === "situacoes") ||
        (operation.name === "list_cash_entries" && key === "idsCategorias");
      for (const item of value) search.append(plainArrayKey ? key : `${key}[]`, String(item));
    } else search.set(key, String(value));
  }
  let body = input.body;
  if (operation.name === "create_batch_movement") body = { ...optionalRecord(body), idLote: input.idLote };
  if (operation.name === "update_cash_entry") body = { ...optionalRecord(body), id: input.idCaixa };
  return {
    pathname: `${pathname}${search.size ? `?${search}` : ""}`,
    init: {
      method: operation.method,
      headers: {
        ...blingHeaders,
        "authorization": `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  };
}
export function validateBlingInput(name: string, input: Record<string, unknown>): void {
  if (name === "get_product_price_lists" && (input.categoria === undefined) !== (input.idVinculo === undefined)) {
    throw new ProviderRequestError(
      400,
      "categoria and idVinculo must be supplied together",
      undefined,
      "invalid_input",
    );
  }
  if (name === "download_invoice") {
    const key = String(input.chaveAcesso);
    if (key.length !== 44 || [...key].some((char) => char < "0" || char > "9"))
      throw new ProviderRequestError(400, "chaveAcesso must contain 44 digits", undefined, "invalid_input");
  }
  const body = optionalRecord(input.body);
  if (
    (name === "create_invoice" ||
      name === "update_invoice" ||
      name === "create_consumer_invoice" ||
      name === "update_consumer_invoice") &&
    (body?.finalidade === 5 || body?.finalidade === 6) &&
    !optionalRawString(body.tipoNota)
  ) {
    throw new ProviderRequestError(
      400,
      "tipoNota is required for credit or debit invoices",
      undefined,
      "invalid_input",
    );
  }
}
