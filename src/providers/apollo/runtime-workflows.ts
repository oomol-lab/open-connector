import type { ApolloActionHandler } from "./runtime-common.ts";

import { looseArray, optionalRecord } from "../../core/cast.ts";
import { requestApolloRecord } from "./runtime-common.ts";
import { updateApolloSequence } from "./runtime-sequences.ts";
export const apolloWorkflowHandlers: Record<string, ApolloActionHandler> = {
  async add_people_to_prospects(input, fetcher) {
    const f = input.input;
    const enrichment = await requestApolloRecord(input, fetcher, {
      path: "/api/v1/people/bulk_match",
      method: "POST",
      body: { details: (f.personIds as string[]).map((id) => ({ id })) },
    });
    const people = looseArray(enrichment.matches)
      .map(optionalRecord)
      .filter((p) => p !== undefined);
    const contacts = people.map((p) => ({
      person_id: p.id,
      first_name: p.first_name,
      last_name: p.last_name,
      email: p.email,
      title: p.title,
      linkedin_url: p.linkedin_url,
      organization_id: p.organization_id,
      organization_name: optionalRecord(p.organization)?.name,
    }));
    const saved = contacts.length
      ? await requestApolloRecord(input, fetcher, {
          path: "/api/v1/contacts/bulk_create",
          method: "POST",
          body: {
            contacts,
            append_label_names: f.appendLabelNames,
            owner_id: f.ownerId,
            run_dedupe: f.runDedupe ?? true,
          },
        })
      : {};
    return {
      createdContacts: looseArray(saved.created_contacts),
      existingContacts: looseArray(saved.existing_contacts),
      raw: { enrichment, saved },
    };
  },
  async create_sequence_step(input, fetcher) {
    const steps = [
      ...(input.input.existingSteps as Record<string, unknown>[]),
      input.input.step as Record<string, unknown>,
    ].map((step, i) => ({ ...step, position: i + 1 }));
    return updateApolloSequence(
      { ...input, input: { sequenceId: input.input.sequenceId, emailerSteps: steps } },
      fetcher,
    );
  },
};
