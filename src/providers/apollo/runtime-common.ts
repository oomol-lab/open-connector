import type { ApiKeyProviderContext } from "../provider-executors.ts";
import type { ApolloRequestInput } from "./request.ts";

import { looseArray, recordOrEmpty } from "../../core/cast.ts";
import { ProviderRequestError, requiredInputString, requiredResponseRecord } from "../provider-runtime.ts";
import { requestApolloJson } from "./request.ts";

export type ApolloActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

export function apolloPathId(value: unknown, field: string): string {
  const id = requiredInputString(value, field);
  if (id === "." || id === "..")
    throw new ProviderRequestError(400, `${field} cannot be . or ..`, undefined, "invalid_input");
  return encodeURIComponent(id);
}

export async function requestApolloRecord(
  context: ApiKeyProviderContext,
  operation: ApolloRequestInput,
): Promise<Record<string, unknown>> {
  return requiredResponseRecord(await requestApolloJson(context, operation), "Apollo response");
}

export function apolloRecordResult(
  raw: Record<string, unknown>,
  source: string,
  field: string = source,
): Record<string, unknown> {
  return { [field]: requiredResponseRecord(raw[source], `Apollo ${source}`), raw };
}

export function apolloListResult(
  raw: Record<string, unknown>,
  source: string,
  field: string = source,
): Record<string, unknown> {
  if (raw[source] != null && !Array.isArray(raw[source]))
    throw new ProviderRequestError(502, `Apollo ${source} response must be an array`, undefined, "provider_error");
  return { [field]: looseArray(raw[source]), pagination: recordOrEmpty(raw.pagination), raw };
}
