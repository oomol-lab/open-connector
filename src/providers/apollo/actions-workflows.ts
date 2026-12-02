import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { updateStepSchema } from "./actions-sequences.ts";
import { apolloRaw, apolloRecord, idList, rawOutput, stringList } from "./schemas.ts";
export const apolloWorkflowActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "add_people_to_prospects",
    description:
      "Enrich up to 10 Apollo people IDs, then save matched profiles as workspace contacts. Consumes enrichment credits. Unmatched people are not saved. A failure after enrichment may already have consumed credits; inspect saved contacts before retrying.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "People to save as prospects.",
      {
        personIds: idList("Global Apollo people IDs, not saved contact IDs.", 10),
        appendLabelNames: stringList("Lists to apply to saved contacts."),
        ownerId: s.string("Owner user ID for saved contacts."),
        runDedupe: s.boolean(
          "Enable full contact deduplication. Defaults to true for this workflow; existing matches are returned without overwriting them.",
        ),
      },
      { required: ["personIds"] },
    ),
    outputSchema: s.requiredObject("Saved prospects and enrichment results.", {
      createdContacts: s.array("Newly saved contacts.", apolloRecord),
      existingContacts: s.array("Existing matching contacts.", apolloRecord),
      raw: apolloRaw,
    }),
  }),
  defineProviderAction("apollo", {
    name: "create_sequence_step",
    description:
      "Add a step using Apollo's complete-list sequence update API. You must supply every current step and touch to retain in existingSteps; omitted existing steps are removed. Use an empty list only for an empty sequence. Do not use a stale snapshot. Credit usage: 0 credits.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.requiredObject("Sequence step addition with an explicit current snapshot.", {
      sequenceId: s.nonEmptyString("Sequence ID."),
      existingSteps: s.array("Complete current step list, including existing step and touch IDs. Order is preserved.", {
        ...updateStepSchema,
        required: ["id"],
      }),
      step: {
        ...updateStepSchema,
        description: "New step to append. Do not supply an existing step ID.",
        not: { required: ["id"] },
      },
    }),
    outputSchema: rawOutput,
  }),
];
