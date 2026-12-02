import type { ApolloActionHandler } from "./runtime-common.ts";

import {
  looseArray,
  optionalBoolean,
  optionalNumber,
  optionalRawString,
  optionalRecord,
  optionalStringArray,
} from "../../core/cast.ts";
import { ProviderRequestError, requiredResponseRecord } from "../provider-runtime.ts";
import { apolloListResult, apolloPathId, apolloRecordResult, requestApolloRecord } from "./runtime-common.ts";
function personMatchBody(f: Record<string, unknown>): {
  id: string | undefined;
  email: string | undefined;
  hashed_email: string | undefined;
  linkedin_url: string | undefined;
  name: string | undefined;
  first_name: string | undefined;
  last_name: string | undefined;
  organization_name: string | undefined;
  domain: string | undefined;
} {
  return {
    id: optionalRawString(f.id),
    email: optionalRawString(f.email),
    hashed_email: optionalRawString(f.hashedEmail),
    linkedin_url: optionalRawString(f.linkedinUrl),
    name: optionalRawString(f.name),
    first_name: optionalRawString(f.firstName),
    last_name: optionalRawString(f.lastName),
    organization_name: optionalRawString(f.organizationName),
    domain: optionalRawString(f.domain),
  };
}
export function enrichmentQuery(f: Record<string, unknown>): {
  reveal_personal_emails: boolean | undefined;
  reveal_phone_number: boolean | undefined;
  run_waterfall_email: boolean | undefined;
  run_waterfall_phone: boolean | undefined;
  webhook_url: string | undefined;
  poll_only: boolean | undefined;
} {
  const webhookUrl = optionalRawString(f.webhookUrl);
  const async =
    optionalBoolean(f.revealPhoneNumber) ||
    optionalBoolean(f.runWaterfallEmail) ||
    optionalBoolean(f.runWaterfallPhone);
  const pollOnly = optionalBoolean(f.pollOnly) ?? (async && !webhookUrl ? true : undefined);
  if (webhookUrl && pollOnly)
    throw new ProviderRequestError(400, "webhookUrl cannot be combined with pollOnly=true", undefined, "invalid_input");
  return {
    reveal_personal_emails: optionalBoolean(f.revealPersonalEmails),
    reveal_phone_number: optionalBoolean(f.revealPhoneNumber),
    run_waterfall_email: optionalBoolean(f.runWaterfallEmail),
    run_waterfall_phone: optionalBoolean(f.runWaterfallPhone),
    webhook_url: webhookUrl,
    poll_only: pollOnly,
  };
}
export function enrichmentRequestId(raw: Record<string, unknown>): string | undefined {
  const phoneStatus = optionalRecord(raw.phone_enrichment)?.status;
  const waterfallStatus = optionalRecord(raw.waterfall)?.status;
  if (phoneStatus !== "pending" && waterfallStatus !== "accepted") return undefined;
  const exact = optionalRawString(raw.request_id_str) ?? optionalRawString(raw.request_id);
  if (exact) return exact;
  const numeric = optionalNumber(raw.request_id);
  return numeric !== undefined && Number.isSafeInteger(numeric) ? String(numeric) : undefined;
}
export const apolloEnrichmentHandlers: Record<string, ApolloActionHandler> = {
  async bulk_enrich_people(input, fetcher) {
    const raw = await requestApolloRecord(input, fetcher, {
      path: "/api/v1/people/bulk_match",
      method: "POST",
      query: enrichmentQuery(input.input),
      body: { details: (input.input.details as Record<string, unknown>[]).map(personMatchBody) },
    });
    return { matches: looseArray(raw.matches), requestId: enrichmentRequestId(raw), raw };
  },
  async bulk_enrich_organizations(input, fetcher) {
    const f = input.input;
    const details = f.details as Record<string, unknown>[] | undefined;
    const raw = await requestApolloRecord(input, fetcher, {
      path: "/api/v1/organizations/bulk_enrich",
      method: "POST",
      query: { "domains[]": optionalStringArray(f.domains) },
      body: details
        ? {
            details: details.map((d) => ({
              domain: d.domain,
              linkedin_url: d.linkedinUrl,
              name: d.name,
              website: d.website,
            })),
          }
        : undefined,
    });
    return { organizations: looseArray(raw.organizations), raw };
  },
  async get_organization(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/organizations/${apolloPathId(input.input.organizationId, "organizationId")}`,
      }),
      "organization",
    );
  },
  async get_organization_job_postings(input, fetcher) {
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/organizations/${apolloPathId(input.input.organizationId, "organizationId")}/job_postings`,
        query: {
          page: optionalNumber(input.input.page),
          per_page: optionalNumber(input.input.perPage),
        },
      }),
      "organization_job_postings",
      "jobPostings",
    );
  },
  async search_news_articles(input, fetcher) {
    const f = input.input;
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/news_articles/search",
        method: "POST",
        query: {
          "organization_ids[]": optionalStringArray(f.organizationIds),
          "categories[]": optionalStringArray(f.categories),
          "published_at[min]": optionalRawString(f.publishedAfter),
          "published_at[max]": optionalRawString(f.publishedBefore),
          "page": optionalNumber(f.page),
          "per_page": optionalNumber(f.perPage),
        },
      }),
      "news_articles",
      "articles",
    );
  },
  async get_enrichment_result(input, fetcher) {
    try {
      const raw = await requestApolloRecord(input, fetcher, {
        path: `/api/v1/webhook_result/${apolloPathId(input.input.requestId, "requestId")}`,
      });
      const result = optionalRecord(raw.webhook_result);
      if (!result && raw.webhook_status === "in_progress") return { status: "running", raw };
      return {
        status: "succeeded",
        result: requiredResponseRecord(raw.webhook_result, "Apollo enrichment result"),
        raw,
      };
    } catch (error) {
      if (
        error instanceof ProviderRequestError &&
        optionalRecord(error.details)?.upstreamCode === "WEBHOOK_RESULT.NOT_FOUND.RESULT_PENDING"
      )
        return { status: "running" };
      throw error;
    }
  },
};
