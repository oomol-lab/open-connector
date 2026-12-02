import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import {
  customFields,
  emptyInput,
  idList,
  listOutput,
  pageFields,
  rawOutput,
  recordOutput,
  stringList,
} from "./schemas.ts";
const accountFields: Record<string, JsonSchema> = {
  name: s.string("Account name."),
  domain: s.string("Company domain without www or a URL scheme."),
  ownerId: s.string("Apollo workspace user ID to assign as owner."),
  accountStageId: s.string("Account stage ID from list_account_stages."),
  phone: s.string("Primary company phone number."),
  rawAddress: s.string("Company address or location."),
  typedCustomFields: customFields,
};
const bulkAccount = s.object(
  "An account to create.",
  {
    ...accountFields,
    phoneStatusCd: s.string("Phone validation status."),
    linkedinUrl: s.string("Company LinkedIn URL."),
    facebookUrl: s.string("Company Facebook URL."),
    twitterUrl: s.string("Company Twitter URL."),
    salesforceId: s.string("Salesforce account ID used for deduplication."),
    hubspotId: s.string("HubSpot company ID used for deduplication."),
    mergedCrmIds: stringList("Additional CRM identifiers."),
    organizationId: s.string("Apollo organization ID."),
    parentAccountId: s.string("Parent account ID."),
  },
  { required: [] },
);
const individualUpdate = s.object(
  "Changes for one existing account.",
  {
    id: s.nonEmptyString("Account ID to update."),
    name: accountFields.name,
    ownerId: accountFields.ownerId,
    accountStageId: accountFields.accountStageId,
    typedCustomFields: customFields,
  },
  { required: ["id"] },
);
export const apolloAccountActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "create_account",
    description: "Create an Apollo CRM account. Does not enrich company data. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object("Account details.", accountFields, { required: [] }),
    outputSchema: recordOutput("account"),
  }),
  defineProviderAction("apollo", {
    name: "get_account",
    description: "Retrieve a saved Apollo account by ID. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Account lookup.", {
      accountId: s.nonEmptyString("Saved account ID, not a global organization ID."),
    }),
    outputSchema: recordOutput("account"),
  }),
  defineProviderAction("apollo", {
    name: "update_account",
    description: "Update an Apollo account. Omitted fields remain unchanged. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Account changes.",
      { accountId: s.nonEmptyString("Account ID."), ...accountFields },
      { required: ["accountId"] },
    ),
    outputSchema: recordOutput("account"),
  }),
  defineProviderAction("apollo", {
    name: "search_accounts",
    description: "Search saved Apollo accounts and return one page with pagination metadata. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Account search filters.",
      {
        organizationName: s.string("Company name keywords."),
        accountStageIds: idList("Account stages to include."),
        accountLabelIds: idList("Account lists to include."),
        sortByField: s.string("Apollo account sort field."),
        sortAscending: s.boolean("Whether to sort ascending."),
        ...pageFields,
      },
      { required: [] },
    ),
    outputSchema: listOutput("accounts"),
  }),
  defineProviderAction("apollo", {
    name: "bulk_create_accounts",
    description:
      "Create up to 100 accounts. Matching existing accounts are returned without modification. Inspect created and existing records in raw. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Batch account creation.",
      {
        accounts: s.array("Accounts to create, at most 100.", bulkAccount, {
          minItems: 1,
          maxItems: 100,
        }),
        appendLabelNames: stringList("List names to add to all accounts."),
        runDedupe: s.boolean(
          "Enable domain, organization ID and name matching; defaults to false. Existing accounts are never overwritten.",
        ),
      },
      { required: ["accounts"] },
    ),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "bulk_update_account_stage",
    description:
      "Update stages, names, owners or custom fields for up to 1000 accounts. Choose common updates or per-account changes. Async mode supports only accountIds. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Batch account updates.",
      {
        accountIds: idList("Accounts receiving common changes.", 1000),
        accountAttributes: s.array("Individual changes, mutually exclusive with accountIds.", individualUpdate, {
          minItems: 1,
          maxItems: 1000,
        }),
        name: accountFields.name,
        ownerId: accountFields.ownerId,
        accountStageId: accountFields.accountStageId,
        async: s.boolean("Queue the common changes instead of waiting for completion."),
      },
      {
        required: [],
        oneOf: [{ required: ["accountIds"] }, { required: ["accountAttributes"] }],
        allOf: [
          {
            if: { properties: { async: { const: true } }, required: ["async"] },
            then: { required: ["accountIds"] },
          },
        ],
      },
    ),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "update_account_ownership",
    description: "Reassign saved Apollo accounts to a workspace user. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.requiredObject("Account ownership changes.", {
      accountIds: idList("Account IDs."),
      ownerId: s.nonEmptyString("New owner user ID."),
    }),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "list_account_stages",
    description: "List available Apollo account stages. This endpoint is not paginated. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInput,
    outputSchema: listOutput("accountStages"),
  }),
];
