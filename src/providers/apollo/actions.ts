import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { apolloAccountActions } from "./actions-accounts.ts";
import { apolloAdminActions } from "./actions-admin.ts";
import { apolloCallActions } from "./actions-calls.ts";
import { apolloContactActions } from "./actions-contacts.ts";
import { apolloConversationActions } from "./actions-conversations.ts";
import { apolloDealActions } from "./actions-deals.ts";
import { apolloEmailActions } from "./actions-emails.ts";
import { apolloEnrichmentActions, companyMatchFields, enrichmentOptions } from "./actions-enrichment.ts";
import { apolloOutreachActions } from "./actions-outreach.ts";
import { apolloReportActions } from "./actions-reports.ts";
import { apolloSequenceActions } from "./actions-sequences.ts";
import { apolloTaskActions } from "./actions-tasks.ts";
import { apolloWorkflowActions } from "./actions-workflows.ts";
const emptyInputSchema = s.requiredObject("The input payload for this action.", {});
const looseObjectSchema = s.looseRequiredObject("An arbitrary JSON object returned by Apollo.", {});
const looseObjectArraySchema = s.array("A list of arbitrary JSON objects returned by Apollo.", looseObjectSchema);
const pageField = s.optional(s.integer("The 1-based page number to request.", { minimum: 1, maximum: 500 }));
const perPageField = s.optional(s.integer("The number of records to request per page.", { minimum: 1, maximum: 100 }));
const revenueField = (description: string) => s.optional(s.integer(description, { minimum: 0 }));
const stringListField = (description: string) =>
  s.optional(s.array(description, s.nonEmptyString("A filter value."), { minItems: 1 }));
const usageOutputSchema = s.requiredObject("The output payload for the Apollo usage stats request.", {
  usage: s.object(
    "The normalized Apollo usage stats payload.",
    {
      teamId: s.optional(s.string("The Apollo team identifier.")),
      credits: s.object(
        "The normalized Apollo credit usage summary.",
        {
          used: s.optional(s.number("The number of credits already used.")),
          limit: s.optional(s.number("The credit limit for the current usage period.")),
          remaining: s.optional(s.number("The number of credits remaining in the current usage period.")),
        },
        { optional: ["used", "limit", "remaining"] },
      ),
      endpoints: s.describe(looseObjectArraySchema, "The Apollo per-endpoint usage summary."),
      usagePeriodStart: s.optional(s.string("The start timestamp of the current usage period.")),
      usagePeriodEnd: s.optional(s.string("The end timestamp of the current usage period.")),
      raw: s.describe(looseObjectSchema, "The raw Apollo usage stats payload."),
    },
    { optional: ["teamId", "usagePeriodStart", "usagePeriodEnd"] },
  ),
});
const searchOrganizationsInputSchema = s.object(
  "The input payload for the Apollo organization search request.",
  {
    page: pageField,
    perPage: perPageField,
    organizationIds: stringListField("Apollo organization IDs used to scope the search."),
    organizationName: s.optional(
      s.nonEmptyString("The organization name query used for partial company-name matching."),
    ),
    organizationLocations: stringListField("The organization headquarters locations to include in the search."),
    excludedOrganizationLocations: stringListField(
      "The organization headquarters locations to exclude from the search.",
    ),
    organizationDomains: stringListField("The bare company domains used to restrict the organization search."),
    organizationKeywordTags: stringListField(
      "The organization industry or specialization keywords used to refine the search.",
    ),
    organizationEmployeeRanges: stringListField("The employee-count ranges expressed as Apollo 'min,max' strings."),
    organizationRevenueMin: revenueField(
      "The minimum annual revenue, in US dollars, used to refine the organization search.",
    ),
    organizationRevenueMax: revenueField(
      "The maximum annual revenue, in US dollars, used to refine the organization search.",
    ),
  },
  { optional: ["organizationName"] },
);
const searchOrganizationsOutputSchema = s.object(
  "The output payload for the Apollo organization search request.",
  {
    organizations: s.describe(looseObjectArraySchema, "The matched Apollo organizations."),
    pagination: s.optional(s.describe(looseObjectSchema, "The Apollo organization-search pagination metadata.")),
    breadcrumbs: s.optional(s.describe(looseObjectArraySchema, "The Apollo organization-search breadcrumb metadata.")),
  },
  { optional: ["pagination", "breadcrumbs"] },
);
const searchPeopleInputSchema = s.object(
  "The input payload for the Apollo people search request.",
  {
    page: pageField,
    perPage: perPageField,
    keywords: s.optional(s.nonEmptyString("The Apollo keywords string used to refine the people search.")),
    personTitles: stringListField("The current job titles to include in the people search."),
    includeSimilarTitles: s.optional(
      s.boolean("Whether Apollo should include titles similar to the supplied person titles."),
    ),
    organizationIds: stringListField("The Apollo organization IDs used to scope the people search."),
    personLocations: stringListField("The person locations to include in the search."),
    personSeniorities: stringListField("The person seniority values to include in the search."),
    contactEmailStatus: stringListField("The Apollo contact-email-status values to include."),
    organizationLocations: stringListField("The organization headquarters locations used to refine the people search."),
    organizationDomains: stringListField("The organization domains used to refine the people search."),
    organizationEmployeeRanges: stringListField("The employee-count ranges expressed as Apollo 'min,max' strings."),
    organizationRevenueMin: revenueField(
      "The minimum annual revenue, in US dollars, used to refine the people search.",
    ),
    organizationRevenueMax: revenueField(
      "The maximum annual revenue, in US dollars, used to refine the people search.",
    ),
  },
  { optional: ["keywords", "includeSimilarTitles"] },
);
const searchPeopleOutputSchema = s.object(
  "The output payload for the Apollo people search request.",
  {
    people: s.describe(looseObjectArraySchema, "The matched Apollo people search results."),
    totalEntries: s.optional(s.integer("Total matching people reported by Apollo; at most 500 pages are accessible.")),
    pagination: s.optional(s.describe(looseObjectSchema, "The Apollo people-search pagination metadata.")),
  },
  { optional: ["pagination"] },
);
const enrichOrganizationInputSchema = s.object(
  "The input payload for the Apollo organization enrichment request.",
  {
    ...companyMatchFields,
  },
  { required: [], minProperties: 1 },
);
const enrichOrganizationOutputSchema = s.requiredObject(
  "The output payload for the Apollo organization enrichment request.",
  {
    organization: s.describe(looseObjectSchema, "The enriched Apollo organization object."),
  },
);
const enrichPersonInputSchema = {
  ...s.object(
    "The input payload for the Apollo person enrichment request.",
    {
      id: s.optional(s.nonEmptyString("The Apollo person identifier.")),
      email: s.optional(s.email("The person's email address.")),
      hashedEmail: s.optional(s.nonEmptyString("The hashed email used for Apollo person matching.")),
      linkedinUrl: s.optional(s.nonEmptyString("The LinkedIn profile URL used for Apollo person matching.")),
      name: s.optional(s.nonEmptyString("The full name used for Apollo person matching.")),
      firstName: s.optional(s.nonEmptyString("The first name used for Apollo person matching.")),
      lastName: s.optional(s.nonEmptyString("The last name used for Apollo person matching.")),
      organizationName: s.optional(s.nonEmptyString("The organization name paired with name-based person matching.")),
      domain: s.optional(s.nonEmptyString("The bare organization domain paired with person matching.")),
      ...Object.fromEntries(Object.entries(enrichmentOptions).map(([key, schema]) => [key, s.optional(schema)])),
    },
    {
      optional: [
        "id",
        "email",
        "hashedEmail",
        "linkedinUrl",
        "name",
        "firstName",
        "lastName",
        "organizationName",
        "domain",
        "revealPersonalEmails",
      ],
    },
  ),
  anyOf: [
    { required: ["id"] },
    { required: ["email"] },
    { required: ["hashedEmail"] },
    { required: ["linkedinUrl"] },
    { required: ["name"] },
    { required: ["firstName", "lastName"] },
  ],
};
const enrichPersonOutputSchema = s.requiredObject("The output payload for the Apollo person enrichment request.", {
  person: s.describe(looseObjectSchema, "The enriched Apollo person object."),
  requestId: s.optional(s.string("Exact asynchronous enrichment request ID string.")),
  raw: s.optional(s.looseObject("Complete enrichment response, including phone and waterfall metadata.")),
});
export const apolloActions: ActionDefinition[] = [
  ...apolloWorkflowActions,
  ...apolloAccountActions,
  ...apolloContactActions,
  ...apolloSequenceActions,
  ...apolloEmailActions,
  ...apolloDealActions,
  ...apolloTaskActions,
  ...apolloCallActions,
  ...apolloConversationActions,
  ...apolloAdminActions,
  ...apolloReportActions,
  ...apolloEnrichmentActions,
  ...apolloOutreachActions,
  defineProviderAction("apollo", {
    name: "get_api_usage_stats",
    description: "Retrieve Apollo API usage statistics for the current team and key.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInputSchema,
    outputSchema: usageOutputSchema,
  }),
  defineProviderAction("apollo", {
    name: "search_organizations",
    description:
      "Search Apollo organizations and return one page with pagination metadata. Consumes 1 Apollo credit per page.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: searchOrganizationsInputSchema,
    outputSchema: searchOrganizationsOutputSchema,
  }),
  defineProviderAction("apollo", {
    name: "search_people",
    description:
      "Search Apollo people without revealing emails or phone numbers. Credit usage: 0 credits. Returns one page and totalEntries when supplied by Apollo.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: searchPeopleInputSchema,
    outputSchema: searchPeopleOutputSchema,
  }),
  defineProviderAction("apollo", {
    name: "enrich_organization",
    description:
      "Enrich an Apollo organization by domain, name, website or LinkedIn URL. Consumes 1 credit per company.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: enrichOrganizationInputSchema,
    outputSchema: enrichOrganizationOutputSchema,
  }),
  defineProviderAction("apollo", {
    name: "enrich_person",
    description:
      "Enrich a person by matching identifiers. Consumes Apollo credits based on requested data. Phone and waterfall results may be asynchronous; use requestId with get_enrichment_result.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: enrichPersonInputSchema,
    outputSchema: enrichPersonOutputSchema,
  }),
];
