import type { ApolloActionHandler } from "./runtime-common.ts";

import { optionalRawString, optionalStringArray } from "../../core/cast.ts";
import { apolloListResult, apolloPathId, apolloRecordResult, requestApolloRecord } from "./runtime-common.ts";
export function contactBody(f: Record<string, unknown>): Record<string, unknown> {
  return {
    first_name: f.firstName,
    last_name: f.lastName,
    organization_name: f.organizationName,
    title: f.title,
    account_id: f.accountId,
    email: f.email,
    website_url: f.websiteUrl,
    label_names: f.labelNames,
    contact_stage_id: f.contactStageId,
    present_raw_address: f.presentRawAddress,
    direct_phone: f.directPhone,
    corporate_phone: f.corporatePhone,
    mobile_phone: f.mobilePhone,
    home_phone: f.homePhone,
    other_phone: f.otherPhone,
    typed_custom_fields: f.typedCustomFields,
  };
}
function contactChanges(f: Record<string, unknown>): Record<string, unknown> {
  return {
    owner_id: f.ownerId,
    email: f.email,
    organization_name: f.organizationName,
    title: f.title,
    first_name: f.firstName,
    last_name: f.lastName,
    account_id: f.accountId,
    present_raw_address: f.presentRawAddress,
    linkedin_url: f.linkedinUrl,
    typed_custom_fields: f.typedCustomFields,
  };
}
export const apolloContactHandlers: Record<string, ApolloActionHandler> = {
  async get_contact(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/contacts/${apolloPathId(input.input.contactId, "contactId")}`,
      }),
      "contact",
    );
  },
  async update_contact(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/contacts/${apolloPathId(input.input.contactId, "contactId")}`,
        method: "PATCH",
        body: contactBody(input.input),
      }),
      "contact",
    );
  },
  async bulk_create_contacts(input, fetcher) {
    const f = input.input;
    const contacts = (f.contacts as Record<string, unknown>[]).map((c) => ({
      first_name: c.firstName,
      last_name: c.lastName,
      email: c.email,
      title: c.title,
      primary_title: c.primaryTitle,
      organization_name: c.organizationName,
      phone: c.phone,
      present_raw_address: c.presentRawAddress,
      linkedin_url: c.linkedinUrl,
      facebook_url: c.facebookUrl,
      twitter_url: c.twitterUrl,
      photo_url: c.photoUrl,
      account_id: c.accountId,
      organization_id: c.organizationId,
      contact_stage_id: c.contactStageId,
      salesforce_id: c.salesforceId,
      hubspot_id: c.hubspotId,
      salesforce_lead_id: c.salesforceLeadId,
      salesforce_contact_id: c.salesforceContactId,
      salesforce_account_id: c.salesforceAccountId,
      outreach_id: c.outreachId,
      salesloft_id: c.salesloftId,
      phone_status_cd: c.phoneStatusCd,
      typed_custom_fields: c.typedCustomFields,
      contact_emails: c.contactEmails,
      phone_numbers: (c.phoneNumbers as Record<string, unknown>[] | undefined)?.map((p) => ({
        raw_number: p.rawNumber,
        position: p.position,
      })),
    }));
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/contacts/bulk_create",
        method: "POST",
        body: {
          contacts,
          append_label_names: f.appendLabelNames,
          owner_id: f.ownerId,
          run_dedupe: f.runDedupe,
        },
      }),
    };
  },
  async bulk_update_contacts(input, fetcher) {
    const f = input.input;
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/contacts/bulk_update",
        method: "POST",
        body: {
          ...contactChanges(f),
          contact_ids: f.contactIds,
          contact_attributes: (f.contactAttributes as Record<string, unknown>[] | undefined)?.map((c) => ({
            id: c.id,
            ...contactChanges(c),
          })),
          async: f.async,
          visible_entity_ids: f.visibleEntityIds,
        },
      }),
    };
  },
  async update_contact_stage(input, fetcher) {
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/contacts/update_stages",
        method: "POST",
        query: {
          "contact_ids[]": optionalStringArray(input.input.contactIds),
          "contact_stage_id": optionalRawString(input.input.contactStageId),
        },
      }),
    };
  },
  async update_contact_ownership(input, fetcher) {
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/contacts/update_owners",
        method: "POST",
        query: {
          "contact_ids[]": optionalStringArray(input.input.contactIds),
          "owner_id": optionalRawString(input.input.ownerId),
        },
      }),
    };
  },
  async list_contact_stages(input, fetcher) {
    return apolloListResult(
      await requestApolloRecord(input, fetcher, { path: "/api/v1/contact_stages" }),
      "contact_stages",
      "contactStages",
    );
  },
};
