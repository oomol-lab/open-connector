import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { apolloRaw, apolloRecord, idList, listOutput, pageFields, recordOutput, stringList } from "./schemas.ts";
const personMatchFields: Record<string, JsonSchema> = {
  id: s.string("Apollo person ID."),
  email: s.string("Person email address."),
  hashedEmail: s.string("MD5 or SHA-256 email hash."),
  linkedinUrl: s.string("LinkedIn profile URL."),
  name: s.string("Full name."),
  firstName: s.string("First name."),
  lastName: s.string("Last name."),
  organizationName: s.string("Current or former employer name."),
  domain: s.string("Employer domain without www or a URL scheme."),
};
export const enrichmentOptions: Record<string, JsonSchema> = {
  revealPersonalEmails: s.boolean("Reveal personal email data when available; may consume additional credits."),
  revealPhoneNumber: s.boolean("Request phone enrichment; may consume additional credits and complete asynchronously."),
  runWaterfallEmail: s.boolean("Enable asynchronous waterfall email enrichment; consumes credits."),
  runWaterfallPhone: s.boolean("Enable asynchronous waterfall phone enrichment; consumes credits."),
  webhookUrl: s.string("Public HTTPS URL where Apollo delivers enrichment results. Omit for polling."),
  pollOnly: s.boolean(
    "Retrieve results by polling instead of webhook. Defaults to true for async enrichment without webhookUrl. Cannot be true with webhookUrl.",
  ),
};
export const companyMatchFields: Record<string, JsonSchema> = {
  domain: s.nonEmptyString("Company domain without www or a URL scheme."),
  linkedinUrl: s.nonEmptyString("Company LinkedIn URL."),
  name: s.nonEmptyString("Company name."),
  website: s.nonEmptyString("Full company website URL."),
};
export const apolloEnrichmentActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "bulk_enrich_people",
    description:
      "Enrich up to 10 people. Consumes Apollo credits based on requested data and your plan. Phone and waterfall enrichment can be asynchronous; use the exact requestId string with get_enrichment_result.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Batch people enrichment.",
      {
        details: s.array(
          "Up to 10 people to match.",
          s.object("Person matching inputs.", personMatchFields, {
            required: [],
            minProperties: 1,
          }),
          { minItems: 1, maxItems: 10 },
        ),
        ...enrichmentOptions,
      },
      { required: ["details"] },
    ),
    outputSchema: s.requiredObject("People enrichment results.", {
      matches: s.array("Matches, including null for unmatched inputs.", s.nullable(apolloRecord)),
      requestId: s.optional(s.string("Exact asynchronous request ID string; use it unchanged.")),
      raw: apolloRaw,
    }),
    followUpActions: ["apollo.get_enrichment_result"],
  }),
  defineProviderAction("apollo", {
    name: "bulk_enrich_organizations",
    description:
      "Enrich up to 10 companies by domains or matching details. Details take precedence over domains. Consumes 1 Apollo credit per company.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Batch company enrichment.",
      {
        domains: s.array("Company domains.", s.nonEmptyString("Company domain."), {
          minItems: 1,
          maxItems: 10,
        }),
        details: s.array(
          "Company matching details.",
          s.object("Company matching inputs.", companyMatchFields, {
            required: [],
            minProperties: 1,
          }),
          { minItems: 1, maxItems: 10 },
        ),
      },
      { required: [], anyOf: [{ required: ["domains"] }, { required: ["details"] }] },
    ),
    outputSchema: s.requiredObject("Company enrichment results.", {
      organizations: s.array("Matched companies, including null for unmatched inputs.", s.nullable(apolloRecord)),
      raw: apolloRaw,
    }),
  }),
  defineProviderAction("apollo", {
    name: "get_organization",
    description: "Get complete company information by Apollo organization ID. Consumes 1 credit per company.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Organization lookup.", {
      organizationId: s.nonEmptyString("Apollo organization ID."),
    }),
    outputSchema: recordOutput("organization"),
  }),
  defineProviderAction("apollo", {
    name: "get_organization_job_postings",
    description:
      "List one page of an organization's job postings. Consumes 1 Apollo credit per page. If no pagination metadata is returned, continue with page until an empty page.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Organization job postings.",
      { organizationId: s.nonEmptyString("Apollo organization ID."), ...pageFields },
      { required: ["organizationId"] },
    ),
    outputSchema: listOutput("jobPostings"),
  }),
  defineProviderAction("apollo", {
    name: "search_news_articles",
    description:
      "Search company news and return one page with pagination metadata. Consumes 1 Apollo credit per page, with up to 25 results per page.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Company news filters.",
      {
        organizationIds: idList("Apollo organizations to search."),
        categories: stringList("Apollo news categories."),
        publishedAfter: s.date("Earliest publication date."),
        publishedBefore: s.date("Latest publication date."),
        ...pageFields,
        perPage: s.integer("News articles per page, at most 25.", { minimum: 1, maximum: 25 }),
      },
      { required: ["organizationIds"] },
    ),
    outputSchema: listOutput("articles"),
  }),
  defineProviderAction("apollo", {
    name: "get_enrichment_result",
    description:
      "Retrieve asynchronous enrichment results using the exact request ID string. RESULT_PENDING errors or an in_progress webhook status without a result mean processing; unknown or expired IDs remain errors.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Enrichment result lookup.", {
      requestId: s.nonEmptyString("Exact requestId string from the enrichment response."),
    }),
    outputSchema: s.requiredObject("Enrichment processing state.", {
      status: s.stringEnum("Normalized processing state.", ["running", "succeeded"]),
      result: s.optional(apolloRaw),
      raw: s.optional(apolloRaw),
    }),
    asyncLifecycle: { startActionId: "apollo.bulk_enrich_people", statusActionId: "apollo.get_enrichment_result" },
  }),
];
