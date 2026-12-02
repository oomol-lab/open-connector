import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { customFields, emptyInput, idList, listOutput, pageFields, recordOutput } from "./schemas.ts";
const fields: Record<string, JsonSchema> = {
  name: s.string("Deal name."),
  ownerId: s.string("Deal owner user ID."),
  amount: s.number("Deal amount in the workspace currency."),
  opportunityStageId: s.string("Deal stage ID."),
  closedDate: s.date("Expected close date in YYYY-MM-DD format."),
  typedCustomFields: customFields,
};
const dealId = s.nonEmptyString("Apollo deal ID.");
export const apolloDealActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "create_deal",
    description: "Create an Apollo deal associated with an optional account. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "New deal.",
      { ...fields, accountId: s.string("Associated account ID.") },
      { required: ["name"] },
    ),
    outputSchema: recordOutput("deal"),
  }),
  defineProviderAction("apollo", {
    name: "get_deal",
    description: "Retrieve an Apollo deal. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Deal lookup.", { dealId }),
    outputSchema: recordOutput("deal"),
  }),
  defineProviderAction("apollo", {
    name: "update_deal",
    description: "Update an Apollo deal, its stage, owner and custom fields. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object("Deal changes.", { dealId, ...fields }, { required: ["dealId"] }),
    outputSchema: recordOutput("deal"),
  }),
  defineProviderAction("apollo", {
    name: "list_deals",
    description: "Search Apollo deals and return one page with pagination metadata. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Deal search filters.",
      {
        name: s.string("Keywords matching deal and account names."),
        accountIds: idList("Account IDs."),
        ownerIds: idList("Deal owner IDs."),
        stageIds: idList("Included deal stages."),
        excludedStageIds: idList("Excluded deal stages."),
        pipelineIds: idList("Deal pipeline IDs."),
        isClosed: s.boolean("Filter closed or open deals; omit for both."),
        amountMin: s.number("Minimum amount in workspace currency."),
        amountMax: s.number("Maximum amount in workspace currency."),
        closeDateMin: s.date("Earliest close date."),
        closeDateMax: s.date("Latest close date."),
        createdDateMin: s.date("Earliest creation date."),
        createdDateMax: s.date("Latest creation date."),
        updatedDateMin: s.date("Earliest update date."),
        updatedDateMax: s.date("Latest update date."),
        sortByField: s.stringEnum("Sort field.", [
          "opportunity_created_at",
          "opportunity_updated_at",
          "opportunity_close_date",
          "amount",
          "is_closed",
          "is_won",
        ]),
        sortAscending: s.boolean("Sort ascending."),
        ...pageFields,
        perPage: s.integer("Records per page, at most 100.", { minimum: 1, maximum: 100 }),
      },
      { required: [] },
    ),
    outputSchema: listOutput("deals"),
  }),
  defineProviderAction("apollo", {
    name: "list_opportunity_stages",
    description:
      "List Apollo deal stages and pipeline identifiers. This endpoint is not paginated. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInput,
    outputSchema: listOutput("stages"),
  }),
];
