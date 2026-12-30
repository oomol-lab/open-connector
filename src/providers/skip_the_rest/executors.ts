import type { ProviderExecutors } from "../../core/types.ts";
import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import { optionalRecord, optionalScalarString, optionalString, recordOrEmpty } from "../../core/cast.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerUserAgent,
  readProviderJsonBody,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "skip_the_rest";
const apiBaseUrl = "https://skiptherest.com/api";

/** The parameters of the API with a meaning of their own, which an amount must not overwrite. */
const caseParameters = new Set([
  "words",
  "kind",
  "tool",
  "tools",
  "people",
  "pay",
  "must",
  "nice",
  "not",
  "uses",
  "leaves",
  "trade",
  "under",
  "money",
  "per",
  "since",
]);

const handlers: ProviderActionHandlers<typeof service, ProviderRuntimeHandler<ProviderRequestContext>> = {
  list_kinds: (input, context) => request("kinds", input, context),
  find_tools: (input, context) => request("find", input, context),
  get_cost: (input, context) => request("cost", input, context),
  compare_tools: (input, context) => request("compare", input, context),
  get_tool: (input, context) => request("tool", input, context),
  list_changes: (input, context) => request("changed", input, context),
};

export const executors: ProviderExecutors = defineProviderExecutors<ProviderRequestContext>({
  service,
  handlers,
  skipDnsValidation: true,
  createContext(context, fetcher): ProviderRequestContext {
    return { fetcher, signal: context.signal };
  },
});

async function request(
  path: string,
  { amounts, ...input }: Record<string, unknown>,
  context: ProviderRequestContext,
): Promise<Record<string, unknown>> {
  const url = new URL(`${apiBaseUrl}/${path}`);
  appendQuery(url, input);
  // The API takes each amount as a parameter of its own, beside the other ones.
  for (const [name, amount] of Object.entries(recordOrEmpty(amounts))) {
    if (caseParameters.has(name)) {
      throw providerInputError(`${name} is not an amount, so give it as a field of its own`);
    }
    appendQuery(url, { [name]: amount });
  }

  return runProviderRequest({ label: "Skip The Rest", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(url, {
      headers: { "accept": "application/json", "user-agent": providerUserAgent },
      signal,
    });
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "Skip The Rest returned invalid JSON",
      invalidJsonFallback: response.ok ? undefined : (text) => text.trim(),
    });
    if (!response.ok) {
      throw new ProviderRequestError(
        response.status,
        optionalString(optionalRecord(payload)?.error) ?? `Skip The Rest request failed with ${response.status}`,
        withRetryAfterSeconds(response, payload),
      );
    }
    return requiredResponseRecord(payload, "Skip The Rest response");
  });
}

function appendQuery(url: URL, query: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      const text = optionalScalarString(item);
      if (text !== undefined) {
        url.searchParams.append(name, text);
      }
    }
  }
}
