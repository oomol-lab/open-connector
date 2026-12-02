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
  async get_contact(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/contacts/${apolloPathId(input.contactId, "contactId")}`,
      }),
      "contact",
    );
  },

  async update_contact(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/contacts/${apolloPathId(input.contactId, "contactId")}`,
        method: "PATCH",
        body: contactBody(input),
      }),
      "contact",
    );
  },

  async bulk_create_contacts(input, context) {
    const contacts = (input.contacts as Record<string, unknown>[]).map((c) => ({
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
      raw: await requestApolloRecord(context, {
        path: "/api/v1/contacts/bulk_create",
        method: "POST",
        body: {
          contacts,
          append_label_names: input.appendLabelNames,
          owner_id: input.ownerId,
          run_dedupe: input.runDedupe,
        },
      }),
    };
  },

  async bulk_update_contacts(input, context) {
    return {
      raw: await requestApolloRecord(context, {
        path: "/api/v1/contacts/bulk_update",
        method: "POST",
        body: {
          ...contactChanges(input),
          contact_ids: input.contactIds,
          contact_attributes: (input.contactAttributes as Record<string, unknown>[] | undefined)?.map((c) => ({
            id: c.id,
            ...contactChanges(c),
          })),
          async: input.async,
          visible_entity_ids: input.visibleEntityIds,
        },
      }),
    };
  },

  async update_contact_stage(input, context) {
    return {
      raw: await requestApolloRecord(context, {
        path: "/api/v1/contacts/update_stages",
        method: "POST",
        query: {
          "contact_ids[]": optionalStringArray(input.contactIds),
          "contact_stage_id": optionalRawString(input.contactStageId),
        },
      }),
    };
  },

  async update_contact_ownership(input, context) {
    return {
      raw: await requestApolloRecord(context, {
        path: "/api/v1/contacts/update_owners",
        method: "POST",
        query: {
          "contact_ids[]": optionalStringArray(input.contactIds),
          "owner_id": optionalRawString(input.ownerId),
        },
      }),
    };
  },

  async list_contact_stages(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, { path: "/api/v1/contact_stages" }),
      "contact_stages",
      "contactStages",
    );
  },
};
