import type { ApiKeyProviderContext } from "../provider-executors.ts";
import type { ApolloActionHandler } from "./runtime-common.ts";

import {
  looseArray,
  optionalBoolean,
  optionalNumber,
  optionalRawString,
  optionalStringArray,
  recordOrEmpty,
} from "../../core/cast.ts";
import { requiredInputString, requiredResponseRecord, requiredResponseString } from "../provider-runtime.ts";
import { requestApolloJson } from "./request.ts";
import { apolloPathId } from "./runtime-common.ts";
import { contactBody } from "./runtime-contacts.ts";

export const apolloOutreachHandlers: Record<string, ApolloActionHandler> = {
  create_contact: createContact,
  search_contacts: searchContacts,
  search_sequences: searchSequences,
  list_email_accounts: listEmailAccounts,
  add_contacts_to_sequence: addContactsToSequence,
  update_contact_status_in_sequence: updateContactStatusInSequence,
};

async function createContact(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  const payload = requiredResponseRecord(
    await requestApolloJson(context, {
      path: "/api/v1/contacts",
      method: "POST",
      body: {
        ...contactBody(input),
        run_dedupe: input.runDedupe,
      },
    }),
    "Apollo create contact response",
  );
  return { contact: requiredResponseRecord(payload.contact, "Apollo contact"), raw: payload };
}

async function searchContacts(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  const payload = requiredResponseRecord(
    await requestApolloJson(context, {
      path: "/api/v1/contacts/search",
      method: "POST",
      body: {
        q_keywords: input.keywords,
        contact_stage_ids: input.contactStageIds,
        contact_label_ids: input.contactLabelIds,
        sort_by_field: input.sortByField,
        sort_ascending: input.sortAscending,
        page: input.page,
        per_page: input.perPage,
      },
    }),
    "Apollo contact search response",
  );
  return {
    contacts: looseArray(payload.contacts),
    pagination: recordOrEmpty(payload.pagination),
    raw: payload,
  };
}

async function searchSequences(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  const payload = requiredResponseRecord(
    await requestApolloJson(context, {
      path: "/api/v1/emailer_campaigns/search",
      method: "POST",
      query: {
        q_name: optionalRawString(input.name),
        page: optionalNumber(input.page),
        per_page: optionalNumber(input.perPage),
      },
    }),
    "Apollo sequence search response",
  );
  return {
    sequences: looseArray(payload.emailer_campaigns),
    pagination: recordOrEmpty(payload.pagination),
    raw: payload,
  };
}

async function listEmailAccounts(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  const payload = requiredResponseRecord(
    await requestApolloJson(context, {
      path: "/api/v1/email_accounts",
    }),
    "Apollo email accounts response",
  );
  return {
    emailAccounts: looseArray(payload.email_accounts).map((value) => {
      const account = requiredResponseRecord(value, "Apollo email account");
      return {
        id: requiredResponseString(account.id, "Apollo email account ID"),
        userId: optionalRawString(account.user_id),
        email: optionalRawString(account.email),
        active: optionalBoolean(account.active),
        type: optionalRawString(account.type),
      };
    }),
  };
}

async function addContactsToSequence(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  const sequenceId = requiredInputString(input.sequenceId, "sequenceId");
  const pathId = apolloPathId(sequenceId, "sequenceId");
  const accounts = optionalStringArray(input.emailAccountIds) ?? [];
  const payload = requiredResponseRecord(
    await requestApolloJson(context, {
      path: `/api/v1/emailer_campaigns/${pathId}/add_contact_ids`,
      method: "POST",
      query: {
        "emailer_campaign_id": sequenceId,
        "contact_ids[]": optionalStringArray(input.contactIds),
        "label_names[]": optionalStringArray(input.labelNames),
        "send_email_from_email_account_id": accounts.length === 1 ? accounts[0] : undefined,
        "send_email_from_email_account_id[]": accounts.length > 1 ? accounts : undefined,
        "send_email_from_email_address": optionalRawString(input.sendEmailFromEmailAddress),
        "sequence_no_email": optionalBoolean(input.sequenceNoEmail),
        "sequence_unverified_email": optionalBoolean(input.sequenceUnverifiedEmail),
        "sequence_job_change": optionalBoolean(input.sequenceJobChange),
        "sequence_active_in_other_campaigns": optionalBoolean(input.sequenceActiveInOtherCampaigns),
        "sequence_finished_in_other_campaigns": optionalBoolean(input.sequenceFinishedInOtherCampaigns),
        "sequence_same_company_in_same_campaign": optionalBoolean(input.sequenceSameCompanyInSameCampaign),
        "contacts_without_ownership_permission": optionalBoolean(input.contactsWithoutOwnershipPermission),
        "add_if_in_queue": optionalBoolean(input.addIfInQueue),
        "contact_verification_skipped": optionalBoolean(input.contactVerificationSkipped),
        "user_id": optionalRawString(input.userId),
        "status": optionalRawString(input.status),
        "auto_unpause_at": optionalRawString(input.autoUnpauseAt),
      },
    }),
    "Apollo sequence enrollment response",
  );
  return {
    contacts: looseArray(payload.contacts),
    skippedContactIds: recordOrEmpty(payload.skipped_contact_ids),
    raw: payload,
  };
}

async function updateContactStatusInSequence(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  const payload = requiredResponseRecord(
    await requestApolloJson(context, {
      path: "/api/v1/emailer_campaigns/remove_or_stop_contact_ids",
      method: "POST",
      query: {
        "emailer_campaign_ids[]": optionalStringArray(input.sequenceIds),
        "contact_ids[]": optionalStringArray(input.contactIds),
        "mode": optionalRawString(input.mode),
      },
    }),
    "Apollo sequence contact status response",
  );
  return { raw: payload };
}
