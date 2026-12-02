import type { ApiKeyActionRequest } from "../provider-executors.ts";
import type { ApolloRequestInput } from "./request.ts";

import { looseArray, recordOrEmpty } from "../../core/cast.ts";
import { ProviderRequestError, requiredInputString, requiredResponseRecord } from "../provider-runtime.ts";
import { requestApolloJson } from "./request.ts";
export type ApolloActionHandler = (input: ApiKeyActionRequest, fetcher: typeof fetch) => Promise<unknown>;
interface ApolloOperation {
  path: string;
  method?: ApolloRequestInput["method"];
  query?: ApolloRequestInput["query"];
  body?: Record<string, unknown>;
}
export function apolloPathId(value: unknown, field: string): string {
  const id = requiredInputString(value, field);
  if (id === "." || id === "..")
    throw new ProviderRequestError(400, `${field} cannot be . or ..`, undefined, "invalid_input");
  return encodeURIComponent(id);
}
export async function requestApolloRecord(
  input: ApiKeyActionRequest,
  fetcher: typeof fetch,
  operation: ApolloOperation,
): Promise<Record<string, unknown>> {
  return requiredResponseRecord(
    await requestApolloJson({
      apiKey: input.apiKey,
      signal: input.signal,
      fetcher,
      path: operation.path,
      method: operation.method,
      query: operation.query,
      body: operation.body,
    }),
    "Apollo response",
  );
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
