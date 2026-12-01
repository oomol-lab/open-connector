import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";
import type { ApolloQueryValue } from "./request.ts";

import { compactObject, optionalNumber, optionalRecord, optionalString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { requiredInputString, requiredResponseRecord, readProviderErrorTextBody } from "../provider-runtime.ts";
import { apolloOutreachHandlers } from "./outreach.ts";
import { apolloApiBaseUrl, requestApolloJson, createApolloError } from "./request.ts";

const service = "apollo";

type ApolloActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

const apolloActionHandlers: Record<string, ApolloActionHandler> = {
  ...apolloOutreachHandlers,
  get_api_usage_stats(_input, context) {
    return getApiUsageStats(context);
  },
  search_organizations(input, context) {
    return searchOrganizations(input, context);
  },
  search_people(input, context) {
    return searchPeople(input, context);
  },
  enrich_organization(input, context) {
    return enrichOrganization(input, context);
  },
  enrich_person(input, context) {
    return enrichPerson(input, context);
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, apolloActionHandlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apolloApiBaseUrl,
  auth: { type: "api_key_header", name: "x-api-key" },
  skipDnsValidation: true,
  async readError(response) {
    const text = await readProviderErrorTextBody(response, "Apollo proxy error");
    let payload: unknown = text;
    try {
      payload = JSON.parse(text);
    } catch {}
    return createApolloError(response.status, payload, "execute");
  },
  customizeRequest({ headers }) {
    headers.set("accept", "application/json");
  },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const payload = await requestApolloJson({
      apiKey: input.apiKey,
      path: "/api/v1/usage_stats/api_usage_stats",
      method: "POST",
      fetcher,
      signal,
      phase: "validate",
    });
    const usage = normalizeUsageStats(payload);

    return {
      profile: {
        accountId: usage.teamId,
        displayName: "Apollo Master API Key",
      },
      metadata: compactObject({
        apiBaseUrl: apolloApiBaseUrl,
        validationEndpoint: "/api/v1/usage_stats/api_usage_stats",
        teamId: usage.teamId,
        creditsUsed: usage.credits.used,
        creditsLimit: usage.credits.limit,
        creditsRemaining: usage.credits.remaining,
        usagePeriodStart: usage.usagePeriodStart,
        usagePeriodEnd: usage.usagePeriodEnd,
      }),
    };
  },
};

async function getApiUsageStats(context: ApiKeyProviderContext): Promise<unknown> {
  const payload = await requestApolloJson({
    apiKey: context.apiKey,
    path: "/api/v1/usage_stats/api_usage_stats",
    method: "POST",
    fetcher: context.fetcher,
    signal: context.signal,
    phase: "execute",
  });

  return {
    usage: normalizeUsageStats(payload),
  };
}

async function searchOrganizations(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const payload = await requestApolloJson({
    apiKey: context.apiKey,
    path: "/api/v1/mixed_companies/search",
    method: "POST",
    query: buildOrganizationSearchQuery(input),
    fetcher: context.fetcher,
    signal: context.signal,
    phase: "execute",
  });
  const record = requiredResponseRecord(payload, "Apollo organization search response");

  return {
    organizations: Array.isArray(record.organizations) ? record.organizations : [],
    pagination: optionalRecord(record.pagination),
    breadcrumbs: Array.isArray(record.breadcrumbs) ? record.breadcrumbs : undefined,
  };
}

async function searchPeople(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const payload = await requestApolloJson({
    apiKey: context.apiKey,
    path: "/api/v1/mixed_people/api_search",
    method: "POST",
    query: buildPeopleSearchQuery(input),
    fetcher: context.fetcher,
    signal: context.signal,
    phase: "execute",
  });
  const record = requiredResponseRecord(payload, "Apollo people search response");

  return {
    people: Array.isArray(record.people) ? record.people : [],
    pagination: optionalRecord(record.pagination),
  };
}

async function enrichOrganization(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const payload = await requestApolloJson({
    apiKey: context.apiKey,
    path: "/api/v1/organizations/enrich",
    method: "GET",
    query: {
      domain: requiredInputString(input.domain, "domain"),
    },
    fetcher: context.fetcher,
    signal: context.signal,
    phase: "execute",
  });

  return {
    organization: unwrapApolloEntity(payload, "organization"),
  };
}

async function enrichPerson(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const payload = await requestApolloJson({
    apiKey: context.apiKey,
    path: "/api/v1/people/match",
    method: "POST",
    query: buildPeopleEnrichmentQuery(input),
    fetcher: context.fetcher,
    signal: context.signal,
    phase: "execute",
  });

  return {
    person: unwrapApolloEntity(payload, "person"),
  };
}

function buildOrganizationSearchQuery(input: Record<string, unknown>): Record<string, ApolloQueryValue> {
  return compactObject({
    "page": optionalNumber(input.page),
    "per_page": optionalNumber(input.perPage),
    "q_organization_name": optionalString(input.organizationName),
    "organization_ids[]": asStringList(input.organizationIds),
    "organization_locations[]": asStringList(input.organizationLocations),
    "organization_not_locations[]": asStringList(input.excludedOrganizationLocations),
    "q_organization_domains_list[]": asStringList(input.organizationDomains),
    "q_organization_keyword_tags[]": asStringList(input.organizationKeywordTags),
    "organization_num_employees_ranges[]": asStringList(input.organizationEmployeeRanges),
    "revenue_range[min]": optionalNumber(input.organizationRevenueMin),
    "revenue_range[max]": optionalNumber(input.organizationRevenueMax),
  });
}

function buildPeopleSearchQuery(input: Record<string, unknown>): Record<string, ApolloQueryValue> {
  return compactObject({
    "page": optionalNumber(input.page),
    "per_page": optionalNumber(input.perPage),
    "q_keywords": optionalString(input.keywords),
    "person_titles[]": asStringList(input.personTitles),
    "include_similar_titles": typeof input.includeSimilarTitles === "boolean" ? input.includeSimilarTitles : undefined,
    "organization_ids[]": asStringList(input.organizationIds),
    "person_locations[]": asStringList(input.personLocations),
    "person_seniorities[]": asStringList(input.personSeniorities),
    "contact_email_status[]": asStringList(input.contactEmailStatus),
    "organization_locations[]": asStringList(input.organizationLocations),
    "q_organization_domains_list[]": asStringList(input.organizationDomains),
    "organization_num_employees_ranges[]": asStringList(input.organizationEmployeeRanges),
    "revenue_range[min]": optionalNumber(input.organizationRevenueMin),
    "revenue_range[max]": optionalNumber(input.organizationRevenueMax),
  });
}

function buildPeopleEnrichmentQuery(input: Record<string, unknown>): Record<string, ApolloQueryValue> {
  return compactObject({
    id: optionalString(input.id),
    email: optionalString(input.email),
    hashed_email: optionalString(input.hashedEmail),
    linkedin_url: optionalString(input.linkedinUrl),
    name: optionalString(input.name),
    first_name: optionalString(input.firstName),
    last_name: optionalString(input.lastName),
    organization_name: optionalString(input.organizationName),
    domain: optionalString(input.domain),
    reveal_personal_emails: typeof input.revealPersonalEmails === "boolean" ? input.revealPersonalEmails : undefined,
  });
}

function normalizeUsageStats(payload: unknown): {
  teamId?: string;
  credits: {
    used?: number;
    limit?: number;
    remaining?: number;
  };
  endpoints: unknown[];
  usagePeriodStart?: string;
  usagePeriodEnd?: string;
  raw: Record<string, unknown>;
} {
  const record = requiredResponseRecord(payload, "Apollo usage stats response");
  const creditsRecord = optionalRecord(record.credits) ?? {};

  return {
    teamId: optionalString(record.team_id),
    credits: {
      used: optionalNumber(creditsRecord.used),
      limit: optionalNumber(creditsRecord.limit),
      remaining: optionalNumber(creditsRecord.remaining),
    },
    endpoints: Array.isArray(record.endpoints) ? record.endpoints : [],
    usagePeriodStart: optionalString(record.usage_period_start),
    usagePeriodEnd: optionalString(record.usage_period_end),
    raw: record,
  };
}

function unwrapApolloEntity(payload: unknown, entityKey: string): Record<string, unknown> {
  const record = requiredResponseRecord(payload, `Apollo ${entityKey} response`);
  const nested = optionalRecord(record[entityKey]);
  return nested ?? record;
}

function asStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const normalized = value.map((item) => optionalString(item)).filter((item): item is string => !!item);
  return normalized.length > 0 ? normalized : undefined;
}
