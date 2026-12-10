import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalBoolean, optionalInteger, optionalNumber, optionalString } from "../../core/cast.ts";
import { arrayPayload, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { encodeNonDotPathSegment, requiredInputString, runProviderRequest } from "../provider-runtime.ts";

const service = "igaming_tools";
const providerName = "iGaming Tools API";
const apiBaseUrl = "https://i-gaming.tools/api/v1";

type Handler = ProviderRuntimeHandler<ApiKeyProviderContext>;

const igamingToolsActionHandlers: ProviderActionHandlers<"igaming_tools", Handler> = {
  async search_slots(input, context) {
    const page = await listPage(context, "/slots/", {
      search: optionalString(input.search),
      provider: optionalString(input.provider),
      game_category: optionalString(input.game_category),
      volatility: optionalString(input.volatility),
      mechanic: optionalString(input.mechanic),
      has_bonus_buy: optionalBoolean(input.has_bonus_buy),
      rtp_min: optionalNumber(input.rtp_min),
      rtp_max: optionalNumber(input.rtp_max),
      released_after: optionalString(input.released_after),
      released_before: optionalString(input.released_before),
      ordering: optionalString(input.ordering),
      page_size: optionalInteger(input.page_size),
      cursor: optionalString(input.cursor),
    });
    return { slots: page.results, nextCursor: page.nextCursor };
  },
  async get_slot(input, context) {
    const slug = encodeNonDotPathSegment(requiredInputString(input.slug, "slug"));
    const record = objectPayload(await requestIgamingTools(context, `/slots/${slug}/`), "iGaming Tools slot");
    // The detail envelope also carries screenshots and a raw spec sheet; agents only need the slot record.
    return { slot: objectPayload(record.data, "iGaming Tools slot data") };
  },
  async list_providers(input, context) {
    const page = await listPage(context, "/providers/", brandListQuery(input));
    return { providers: page.results, nextCursor: page.nextCursor };
  },
  async get_provider(input, context) {
    const slug = encodeNonDotPathSegment(requiredInputString(input.slug, "slug"));
    return {
      provider: objectPayload(await requestIgamingTools(context, `/providers/${slug}/`), "iGaming Tools provider"),
    };
  },
  async list_regulators(input, context) {
    const page = await listPage(context, "/regulators/", brandListQuery(input));
    return { regulators: page.results, nextCursor: page.nextCursor };
  },
  async list_news(input, context) {
    const page = await listPage(context, "/news/", {
      brand_slug: optionalString(input.brand_slug),
      language: optionalString(input.language),
      published_after: optionalString(input.published_after),
      published_before: optionalString(input.published_before),
      page_size: optionalInteger(input.page_size),
      cursor: optionalString(input.cursor),
    });
    return { articles: page.results, nextCursor: page.nextCursor };
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, igamingToolsActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Token " },
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    await requestIgamingTools({ apiKey: input.apiKey, fetcher, signal }, "/stats/", {}, "validate");
    return {
      profile: { accountId: "igaming_tools:api-key", displayName: "iGaming Tools API Key" },
      metadata: { apiBaseUrl, validationEndpoint: "/stats/" },
    };
  },
};

interface ListPage {
  results: unknown[];
  nextCursor: string | null;
}

function brandListQuery(input: Record<string, unknown>): Record<string, QueryValue> {
  return {
    search: optionalString(input.search),
    country: optionalString(input.country),
    page_size: optionalInteger(input.page_size),
    cursor: optionalString(input.cursor),
  };
}

/** List endpoints return `{ next, previous, results }`; `next` is a full URL whose `cursor` parameter continues the list. */
async function listPage(
  context: ApiKeyProviderContext,
  path: string,
  query: Record<string, QueryValue>,
): Promise<ListPage> {
  const page = objectPayload(await requestIgamingTools(context, path, query), `iGaming Tools ${path}`);
  const next = optionalString(page.next);
  return {
    results: arrayPayload(page.results, `iGaming Tools ${path} results`),
    nextCursor: next ? new URL(next).searchParams.get("cursor") : null,
  };
}

function requestIgamingTools(
  context: ApiKeyProviderContext,
  path: string,
  query: Record<string, QueryValue> = {},
  phase: ProviderRequestPhase = "execute",
): Promise<unknown> {
  return runProviderRequest({ label: providerName, signal: context.signal }, (signal) =>
    requestJson({
      providerName,
      baseUrl: apiBaseUrl,
      path,
      fetcher: context.fetcher,
      headers: { authorization: `Token ${context.apiKey}` },
      signal,
      query,
      phase,
    }),
  );
}
