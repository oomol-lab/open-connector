import type { ApiKeyActionRequest } from "../provider-executors.ts";
import type { ApolloActionHandler } from "./runtime-common.ts";

import { compactObject, optionalNumber, optionalRawString, optionalRecord } from "../../core/cast.ts";
import { requiredResponseRecord } from "../provider-runtime.ts";
import { apolloOutreachHandlers } from "./outreach.ts";
import { requestApolloJson } from "./request.ts";
import { apolloAccountHandlers } from "./runtime-accounts.ts";
import { apolloAdminHandlers } from "./runtime-admin.ts";
import { apolloCallHandlers } from "./runtime-calls.ts";
import { apolloContactHandlers } from "./runtime-contacts.ts";
import { apolloConversationHandlers } from "./runtime-conversations.ts";
import { apolloDealHandlers } from "./runtime-deals.ts";
import { apolloEmailHandlers } from "./runtime-emails.ts";
import { apolloEnrichmentHandlers, enrichmentQuery, enrichmentRequestId } from "./runtime-enrichment.ts";
import { apolloReportHandlers } from "./runtime-reports.ts";
import { apolloSequenceHandlers } from "./runtime-sequences.ts";
import { apolloTaskHandlers } from "./runtime-tasks.ts";
import { apolloWorkflowHandlers } from "./runtime-workflows.ts";
export const apolloActionHandlers: Record<string, ApolloActionHandler> = {
  ...apolloOutreachHandlers,
  ...apolloWorkflowHandlers,
  ...apolloAccountHandlers,
  ...apolloContactHandlers,
  ...apolloSequenceHandlers,
  ...apolloEmailHandlers,
  ...apolloDealHandlers,
  ...apolloTaskHandlers,
  ...apolloCallHandlers,
  ...apolloConversationHandlers,
  ...apolloAdminHandlers,
  ...apolloReportHandlers,
  ...apolloEnrichmentHandlers,
  get_api_usage_stats(input, fetcher) {
    return getApiUsageStats(input, fetcher);
  },
  search_organizations(input, fetcher) {
    return searchOrganizations(input, fetcher);
  },
  search_people(input, fetcher) {
    return searchPeople(input, fetcher);
  },
  enrich_organization(input, fetcher) {
    return enrichOrganization(input, fetcher);
  },
  enrich_person(input, fetcher) {
    return enrichPerson(input, fetcher);
  },
};
async function getApiUsageStats(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const payload = await requestApolloJson({
    apiKey: input.apiKey,
    signal: input.signal,
    path: "/api/v1/usage_stats/api_usage_stats",
    method: "POST",
    fetcher,
  });
  return {
    usage: normalizeUsageStats(payload),
  };
}
async function searchOrganizations(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const payload = await requestApolloJson({
    apiKey: input.apiKey,
    signal: input.signal,
    path: "/api/v1/mixed_companies/search",
    method: "POST",
    query: buildOrganizationSearchQuery(input.input),
    fetcher,
  });
  const record = requiredResponseRecord(payload, "Apollo organization search response");
  return {
    organizations: Array.isArray(record.organizations) ? record.organizations : [],
    pagination: optionalRecord(record.pagination),
    breadcrumbs: Array.isArray(record.breadcrumbs) ? record.breadcrumbs : undefined,
  };
}
async function searchPeople(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const payload = await requestApolloJson({
    apiKey: input.apiKey,
    signal: input.signal,
    path: "/api/v1/mixed_people/api_search",
    method: "POST",
    query: buildPeopleSearchQuery(input.input),
    fetcher,
  });
  const record = requiredResponseRecord(payload, "Apollo people search response");
  return {
    people: Array.isArray(record.people) ? record.people : [],
    totalEntries: optionalNumber(record.total_entries),
    pagination: optionalRecord(record.pagination),
  };
}
async function enrichOrganization(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const payload = await requestApolloJson({
    apiKey: input.apiKey,
    signal: input.signal,
    path: "/api/v1/organizations/enrich",
    method: "GET",
    query: {
      domain: optionalRawString(input.input.domain),
      linkedin_url: optionalRawString(input.input.linkedinUrl),
      name: optionalRawString(input.input.name),
      website: optionalRawString(input.input.website),
    },
    fetcher,
  });
  return {
    organization: unwrapApolloEntity(payload, "organization"),
  };
}
async function enrichPerson(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const payload = await requestApolloJson({
    apiKey: input.apiKey,
    signal: input.signal,
    path: "/api/v1/people/match",
    method: "POST",
    query: { ...buildPeopleEnrichmentQuery(input.input), ...enrichmentQuery(input.input) },
    fetcher,
  });
  return {
    person: unwrapApolloEntity(payload, "person"),
    requestId: enrichmentRequestId(requiredResponseRecord(payload, "Apollo enrichment response")),
    raw: payload,
  };
}
function buildOrganizationSearchQuery(input: Record<string, unknown>) {
  return compactObject({
    "page": optionalNumber(input.page),
    "per_page": optionalNumber(input.perPage),
    "q_organization_name": optionalRawString(input.organizationName),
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
function buildPeopleSearchQuery(input: Record<string, unknown>) {
  return compactObject({
    "page": optionalNumber(input.page),
    "per_page": optionalNumber(input.perPage),
    "q_keywords": optionalRawString(input.keywords),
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
function buildPeopleEnrichmentQuery(input: Record<string, unknown>) {
  return compactObject({
    id: optionalRawString(input.id),
    email: optionalRawString(input.email),
    hashed_email: optionalRawString(input.hashedEmail),
    linkedin_url: optionalRawString(input.linkedinUrl),
    name: optionalRawString(input.name),
    first_name: optionalRawString(input.firstName),
    last_name: optionalRawString(input.lastName),
    organization_name: optionalRawString(input.organizationName),
    domain: optionalRawString(input.domain),
    reveal_personal_emails: typeof input.revealPersonalEmails === "boolean" ? input.revealPersonalEmails : undefined,
  });
}
function normalizeUsageStats(payload: unknown) {
  const record = requiredResponseRecord(payload, "Apollo usage stats response");
  const creditsRecord = optionalRecord(record.credits) ?? {};
  return {
    teamId: optionalRawString(record.team_id),
    credits: {
      used: optionalNumber(creditsRecord.used),
      limit: optionalNumber(creditsRecord.limit),
      remaining: optionalNumber(creditsRecord.remaining),
    },
    endpoints: Array.isArray(record.endpoints) ? record.endpoints : [],
    usagePeriodStart: optionalRawString(record.usage_period_start),
    usagePeriodEnd: optionalRawString(record.usage_period_end),
    raw: record,
  };
}
function unwrapApolloEntity(payload: unknown, entityKey: string) {
  const record = requiredResponseRecord(payload, `Apollo ${entityKey} response`);
  const nested = optionalRecord(record[entityKey]);
  return nested ?? record;
}
function asStringList(value: unknown) {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const normalized = value
    .map((item) => optionalRawString(item))
    .filter((item): item is string => typeof item === "string" && item !== "");
  return normalized.length > 0 ? normalized : undefined;
}
