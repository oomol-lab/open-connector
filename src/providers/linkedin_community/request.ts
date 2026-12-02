import type { OAuthProviderContext } from "../provider-executors.ts";

import { looseArray, optionalNumber, optionalRawString, optionalRecord } from "../../core/cast.ts";
import { buildLinkedinRestHeaders, createLinkedinError } from "../linkedin/shared/runtime.ts";
import { ProviderRequestError, requiredResponseRecord, runProviderRequest } from "../provider-runtime.ts";

interface CommunityRequestOptions {
  method?: string;
  body?: Record<string, unknown>;
  query?: Record<string, string | number | undefined>;
  finder?: boolean;
  restli?: Record<string, string | undefined>;
}

export async function request(
  context: OAuthProviderContext,
  resource: string,
  options: CommunityRequestOptions = {},
): Promise<{ data: Record<string, unknown>; id: string | null }> {
  return runProviderRequest({ label: "LinkedIn Community", signal: context.signal }, async (signal) => {
    const url = new URL(resource, "https://api.linkedin.com/rest/");
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const structured = Object.entries(options.restli ?? {})
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${encodeURIComponent(key)}=${value}`);
    // Rest.li values already contain their protocol syntax; do not re-encode them through URLSearchParams.
    let target = url.toString();
    if (structured.length > 0) {
      const separator = url.search ? "&" : "?";
      target += separator + structured.join("&");
    }

    const response = await context.fetcher(target, {
      method: options.method ?? "GET",
      headers: buildLinkedinRestHeaders(context.accessToken, options.finder ? { "x-restli-method": "FINDER" } : {}),
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal,
    });

    const text = await response.text();
    let payload: unknown = {};
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        if (response.ok)
          throw new ProviderRequestError(502, "LinkedIn returned invalid JSON", undefined, "provider_error");
        payload = { message: text };
      }
    }

    if (!response.ok) throw createLinkedinError(response.status, payload);
    return {
      data: requiredResponseRecord(payload, "LinkedIn response"),
      id: response.headers.get("x-restli-id"),
    };
  });
}

export function page(
  data: Record<string, unknown>,
  input: Record<string, unknown>,
): { items: any[]; nextStart: number | null; raw: Record<string, unknown> } {
  if (!Array.isArray(data.elements))
    throw new ProviderRequestError(
      502,
      "LinkedIn collection response is missing elements",
      undefined,
      "provider_error",
    );
  const items = data.elements;
  const paging = optionalRecord(data.paging);
  const start = optionalNumber(paging?.start) ?? optionalNumber(input.start) ?? 0;
  const count = optionalNumber(paging?.count) ?? optionalNumber(input.count) ?? 10;
  const total = optionalNumber(paging?.total);
  const next = looseArray(paging?.links)
    .map(optionalRecord)
    .find((link) => link?.rel === "next");

  let nextStart: number | null = null;
  if (next) {
    const href = optionalRawString(next.href);
    if (href) {
      const value = new URL(href, "https://api.linkedin.com").searchParams.get("start");
      const parsed = value === null ? NaN : Number(value);
      if (Number.isSafeInteger(parsed) && parsed > start) nextStart = parsed;
    }
    nextStart ??= start + count;
  } else if (total !== undefined && start + count < total) {
    nextStart = start + count;
  } else if (!Array.isArray(paging?.links) && items.length >= count && count > 0) {
    nextStart = start + count;
  }

  return { items, nextStart, raw: data };
}
