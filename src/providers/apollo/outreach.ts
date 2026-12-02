import type { ApiKeyActionRequest } from "../provider-executors.ts";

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
export const apolloOutreachHandlers: Record<
  string,
  (input: ApiKeyActionRequest, fetcher: typeof fetch) => Promise<unknown>
> = {
  create_contact: createContact,
  search_contacts: searchContacts,
  search_sequences: searchSequences,
  list_email_accounts: listEmailAccounts,
  add_contacts_to_sequence: addContactsToSequence,
  update_contact_status_in_sequence: updateContactStatusInSequence,
};
async function createContact(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const fields = input.input;
  const payload = requiredResponseRecord(
    await requestApolloJson({
      apiKey: input.apiKey,
      signal: input.signal,
      path: "/api/v1/contacts",
      method: "POST",
      fetcher,
      body: {
        ...contactBody(fields),
        run_dedupe: fields.runDedupe,
      },
    }),
    "Apollo create contact response",
  );
  return { contact: requiredResponseRecord(payload.contact, "Apollo contact"), raw: payload };
}
async function searchContacts(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const fields = input.input;
  const payload = requiredResponseRecord(
    await requestApolloJson({
      apiKey: input.apiKey,
      signal: input.signal,
      path: "/api/v1/contacts/search",
      method: "POST",
      fetcher,
      body: {
        q_keywords: fields.keywords,
        contact_stage_ids: fields.contactStageIds,
        contact_label_ids: fields.contactLabelIds,
        sort_by_field: fields.sortByField,
        sort_ascending: fields.sortAscending,
        page: fields.page,
        per_page: fields.perPage,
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
async function searchSequences(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const payload = requiredResponseRecord(
    await requestApolloJson({
      apiKey: input.apiKey,
      signal: input.signal,
      path: "/api/v1/emailer_campaigns/search",
      method: "POST",
      fetcher,
      query: {
        q_name: optionalRawString(input.input.name),
        page: optionalNumber(input.input.page),
        per_page: optionalNumber(input.input.perPage),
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
async function listEmailAccounts(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const payload = requiredResponseRecord(
    await requestApolloJson({
      apiKey: input.apiKey,
      signal: input.signal,
      path: "/api/v1/email_accounts",
      fetcher,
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
async function addContactsToSequence(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const fields = input.input;
  const sequenceId = requiredInputString(fields.sequenceId, "sequenceId");
  const pathId = apolloPathId(sequenceId, "sequenceId");
  const accounts = optionalStringArray(fields.emailAccountIds) ?? [];
  const payload = requiredResponseRecord(
    await requestApolloJson({
      apiKey: input.apiKey,
      signal: input.signal,
      path: `/api/v1/emailer_campaigns/${pathId}/add_contact_ids`,
      method: "POST",
      fetcher,
      query: {
        "emailer_campaign_id": sequenceId,
        "contact_ids[]": optionalStringArray(fields.contactIds),
        "label_names[]": optionalStringArray(fields.labelNames),
        "send_email_from_email_account_id": accounts.length === 1 ? accounts[0] : undefined,
        "send_email_from_email_account_id[]": accounts.length > 1 ? accounts : undefined,
        "send_email_from_email_address": optionalRawString(fields.sendEmailFromEmailAddress),
        "sequence_no_email": optionalBoolean(fields.sequenceNoEmail),
        "sequence_unverified_email": optionalBoolean(fields.sequenceUnverifiedEmail),
        "sequence_job_change": optionalBoolean(fields.sequenceJobChange),
        "sequence_active_in_other_campaigns": optionalBoolean(fields.sequenceActiveInOtherCampaigns),
        "sequence_finished_in_other_campaigns": optionalBoolean(fields.sequenceFinishedInOtherCampaigns),
        "sequence_same_company_in_same_campaign": optionalBoolean(fields.sequenceSameCompanyInSameCampaign),
        "contacts_without_ownership_permission": optionalBoolean(fields.contactsWithoutOwnershipPermission),
        "add_if_in_queue": optionalBoolean(fields.addIfInQueue),
        "contact_verification_skipped": optionalBoolean(fields.contactVerificationSkipped),
        "user_id": optionalRawString(fields.userId),
        "status": optionalRawString(fields.status),
        "auto_unpause_at": optionalRawString(fields.autoUnpauseAt),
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
async function updateContactStatusInSequence(input: ApiKeyActionRequest, fetcher: typeof fetch) {
  const payload = requiredResponseRecord(
    await requestApolloJson({
      apiKey: input.apiKey,
      signal: input.signal,
      path: "/api/v1/emailer_campaigns/remove_or_stop_contact_ids",
      method: "POST",
      fetcher,
      query: {
        "emailer_campaign_ids[]": optionalStringArray(input.input.sequenceIds),
        "contact_ids[]": optionalStringArray(input.input.contactIds),
        "mode": optionalRawString(input.input.mode),
      },
    }),
    "Apollo sequence contact status response",
  );
  return { raw: payload };
}
