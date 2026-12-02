import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { contactFields } from "./contact-fields.ts";
import { customFields, emptyInput, idList, listOutput, rawOutput, recordOutput, stringList } from "./schemas.ts";
const { runDedupe: _runDedupe, ...updateFields } = contactFields;
const bulkContact = s.object(
  "A contact to save. Existing matches are returned without overwriting their fields, except email-import placeholders.",
  {
    firstName: contactFields.firstName,
    lastName: contactFields.lastName,
    email: contactFields.email,
    title: contactFields.title,
    primaryTitle: s.string("Primary title; takes precedence over title."),
    organizationName: contactFields.organizationName,
    phone: s.string("Contact phone number."),
    presentRawAddress: contactFields.presentRawAddress,
    linkedinUrl: s.string("LinkedIn profile URL."),
    facebookUrl: s.string("Facebook profile URL."),
    twitterUrl: s.string("Twitter profile URL."),
    photoUrl: s.string("Profile photo URL."),
    accountId: contactFields.accountId,
    organizationId: s.string("Apollo organization ID."),
    contactStageId: contactFields.contactStageId,
    salesforceId: s.string("Salesforce record ID."),
    hubspotId: s.string("HubSpot contact ID."),
    salesforceLeadId: s.string("Salesforce lead ID."),
    salesforceContactId: s.string("Salesforce contact ID."),
    salesforceAccountId: s.string("Salesforce account ID."),
    outreachId: s.string("Outreach record ID."),
    salesloftId: s.string("Salesloft record ID."),
    phoneStatusCd: s.string("Phone validation status."),
    typedCustomFields: customFields,
    contactEmails: s.array(
      "Additional emails and their positions.",
      s.object(
        "Contact email.",
        { email: s.string("Email address."), position: s.integer("Email position.") },
        { required: [] },
      ),
    ),
    phoneNumbers: s.array(
      "Phone numbers and their positions.",
      s.object(
        "Contact phone.",
        { rawNumber: s.string("Phone number."), position: s.integer("Phone position.") },
        { required: [] },
      ),
    ),
  },
  { required: [] },
);
const commonChanges = {
  ownerId: s.string("New owner user ID."),
  email: contactFields.email,
  organizationName: contactFields.organizationName,
  title: contactFields.title,
  firstName: contactFields.firstName,
  lastName: contactFields.lastName,
  accountId: contactFields.accountId,
  presentRawAddress: contactFields.presentRawAddress,
  linkedinUrl: s.string("LinkedIn profile URL."),
  typedCustomFields: customFields,
};
export const apolloContactActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "get_contact",
    description: "Get a saved Apollo contact by ID. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Contact lookup.", {
      contactId: s.nonEmptyString("Saved contact ID."),
    }),
    outputSchema: recordOutput("contact"),
  }),
  defineProviderAction("apollo", {
    name: "update_contact",
    description: "Update saved contact details. Omitted fields remain unchanged. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Contact changes.",
      { contactId: s.nonEmptyString("Saved contact ID."), ...updateFields },
      { required: ["contactId"] },
    ),
    outputSchema: recordOutput("contact"),
  }),
  defineProviderAction("apollo", {
    name: "bulk_create_contacts",
    description:
      "Save up to 100 contacts. Existing matches are not overwritten, except email-import placeholders. Inspect raw for created and existing contacts. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Batch contact creation.",
      {
        contacts: s.array("Contacts to save.", bulkContact, { minItems: 1, maxItems: 100 }),
        appendLabelNames: stringList("Lists to add to every contact."),
        ownerId: s.string("Owner user ID for the batch."),
        runDedupe: s.boolean("Enable full deduplication; defaults to false."),
      },
      { required: ["contacts"] },
    ),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "bulk_update_contacts",
    description:
      "Update up to 1000 contacts with common or individual changes. Batches over 100 are asynchronous; success can mean queued. Use update_contact_stage to change stages. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Batch contact updates.",
      {
        contactIds: idList("Contacts receiving common changes.", 1000),
        contactAttributes: s.array(
          "Individual contact changes.",
          s.object(
            "Changes for one contact.",
            { id: s.nonEmptyString("Contact ID."), ...commonChanges },
            { required: ["id"] },
          ),
          { minItems: 1, maxItems: 1000 },
        ),
        ...commonChanges,
        async: s.boolean("Force asynchronous processing even for a small batch."),
        visibleEntityIds: stringList("Visible entity IDs used by Apollo for the operation."),
      },
      { required: [], oneOf: [{ required: ["contactIds"] }, { required: ["contactAttributes"] }] },
    ),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "update_contact_stage",
    description: "Move saved contacts to an Apollo contact stage. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.requiredObject("Contact stage changes.", {
      contactIds: idList("Contact IDs."),
      contactStageId: s.nonEmptyString("New contact stage ID."),
    }),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "update_contact_ownership",
    description: "Reassign contacts to an Apollo workspace user. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.requiredObject("Contact ownership changes.", {
      contactIds: idList("Contact IDs."),
      ownerId: s.nonEmptyString("New owner user ID."),
    }),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "list_contact_stages",
    description: "List Apollo contact stages. This endpoint is not paginated. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInput,
    outputSchema: listOutput("contactStages"),
  }),
];
