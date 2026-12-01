import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

export const apolloOutreachActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "create_contact",
    operationType: "write",
    requiredScopes: [],
    description:
      "Save a contact in your Apollo workspace. Enrichment is separate. Deduplication is off by default; runDedupe=true can overwrite an existing contact.",
    inputSchema: s.object(
      "Parameters for create_contact.",
      {
        firstName: s.string("Contact first name."),
        lastName: s.string("Contact last name."),
        organizationName: s.string("Employer name."),
        title: s.string("Current job title."),
        accountId: s.string("Existing Apollo account ID."),
        email: s.string(
          "Contact email address; an empty value can clear an existing value when deduplication is enabled.",
        ),
        websiteUrl: s.string("Corporate website URL."),
        labelNames: s.array("List names to assign to the contact.", s.nonEmptyString("An Apollo identifier or label.")),
        contactStageId: s.string("Contact stage ID."),
        presentRawAddress: s.string("Contact location."),
        directPhone: s.string("Primary phone number."),
        corporatePhone: s.string("Office phone number."),
        mobilePhone: s.string("Mobile phone number."),
        homePhone: s.string("Home phone number."),
        otherPhone: s.string("Alternative phone number."),
        typedCustomFields: s.looseObject("Custom field IDs mapped to their values for this workspace."),
        runDedupe: s.boolean(
          "Whether to match and update an existing contact. Defaults to false. Supplied fields overwrite matching records; omitted fields remain unchanged.",
        ),
      },
      { required: [] },
    ),
    outputSchema: s.requiredObject("Results for create_contact.", {
      contact: s.looseObject("The created or matched contact, including its ID."),
      raw: s.looseObject("The complete Apollo response, including skipped records and upstream metadata."),
    }),
  }),
  defineProviderAction("apollo", {
    name: "search_contacts",
    operationType: "read",
    requiredScopes: [],
    description:
      "Search saved workspace contacts, not the global Apollo people database. Returns one page and Apollo pagination metadata.",
    inputSchema: s.object(
      "Parameters for search_contacts.",
      {
        keywords: s.string("Keywords matching contact names, roles, employers, or emails."),
        contactStageIds: s.array("Contact stage IDs to include.", s.nonEmptyString("An Apollo identifier or label."), {
          minItems: 1,
        }),
        contactLabelIds: s.array("Contact label IDs to include.", s.nonEmptyString("An Apollo identifier or label."), {
          minItems: 1,
        }),
        sortByField: s.stringEnum("Field used to sort results.", [
          "contact_last_activity_date",
          "contact_email_last_opened_at",
          "contact_email_last_clicked_at",
          "contact_created_at",
          "contact_updated_at",
        ]),
        sortAscending: s.boolean("Sort ascending when sortByField is supplied."),
        page: s.integer("Page number, starting at 1.", { minimum: 1, maximum: 500 }),
        perPage: s.integer("Records per page, up to 100.", { minimum: 1, maximum: 100 }),
      },
      { required: [] },
    ),
    outputSchema: s.requiredObject("Results for search_contacts.", {
      contacts: s.array("Matching saved contacts.", s.looseObject("An Apollo record.")),
      pagination: s.looseObject("Apollo pagination metadata; empty when omitted upstream."),
      raw: s.looseObject("The complete Apollo response, including skipped records and upstream metadata."),
    }),
  }),
  defineProviderAction("apollo", {
    name: "search_sequences",
    operationType: "read",
    requiredScopes: [],
    description:
      "Search existing outreach sequences by name. Returns one page; configure sequence steps in Apollo before enrolling contacts.",
    inputSchema: s.object(
      "Parameters for search_sequences.",
      {
        name: s.string("A partial sequence name to search for."),
        page: s.integer("Page number, starting at 1.", { minimum: 1 }),
        perPage: s.integer("Records per page.", { minimum: 1 }),
      },
      { required: [] },
    ),
    outputSchema: s.requiredObject("Results for search_sequences.", {
      sequences: s.array(
        "Matching sequences, including their IDs and sharing metadata.",
        s.looseObject("An Apollo record."),
      ),
      pagination: s.looseObject("Apollo pagination metadata; empty when omitted upstream."),
      raw: s.looseObject("The complete Apollo response, including skipped records and upstream metadata."),
    }),
  }),
  defineProviderAction("apollo", {
    name: "list_email_accounts",
    operationType: "read",
    requiredScopes: [],
    description:
      "List linked sending mailboxes to select an email account ID for sequence enrollment. This endpoint is not paginated.",
    inputSchema: s.object("Parameters for list_email_accounts.", {}, { required: [] }),
    outputSchema: s.requiredObject("Results for list_email_accounts.", {
      emailAccounts: s.array(
        "Linked sending mailboxes without credential fields.",
        s.object(
          "A linked sending mailbox.",
          {
            id: s.string("Apollo email account ID."),
            userId: s.string("Owning user ID."),
            email: s.string("Sender email address."),
            active: s.boolean("Whether the mailbox is active."),
            type: s.string("Mailbox provider type."),
          },
          { required: ["id"] },
        ),
      ),
    }),
  }),
  defineProviderAction("apollo", {
    name: "add_contacts_to_sequence",
    operationType: "write",
    requiredScopes: [],
    description:
      "Enroll saved contacts in an existing sequence using explicitly selected mailboxes. This can start sending emails. Inspect skippedContactIds; HTTP success does not mean every contact was enrolled.",
    inputSchema: s.object(
      "Parameters for add_contacts_to_sequence.",
      {
        sequenceId: s.nonEmptyString("Target sequence ID."),
        contactIds: s.array(
          "Saved contact IDs, not people search IDs. Supply contactIds or labelNames.",
          s.nonEmptyString("An Apollo identifier or label."),
          { minItems: 1 },
        ),
        labelNames: s.array(
          "Enroll contacts matching these list names instead of explicit IDs.",
          s.nonEmptyString("An Apollo identifier or label."),
          { minItems: 1 },
        ),
        emailAccountIds: s.array(
          "One or more sending mailbox IDs from list_email_accounts.",
          s.nonEmptyString("An Apollo identifier or label."),
          { minItems: 1 },
        ),
        sendEmailFromEmailAddress: s.string("Specific sender address within the selected mailbox."),
        sequenceNoEmail: s.boolean("Allow contacts without an email."),
        sequenceUnverifiedEmail: s.boolean("Allow unverified email addresses."),
        sequenceJobChange: s.boolean("Allow contacts who recently changed jobs."),
        sequenceActiveInOtherCampaigns: s.boolean(
          "Allow other-sequence enrollment, subject to workspace enrollment rules.",
        ),
        sequenceFinishedInOtherCampaigns: s.boolean("Allow contacts finished in another sequence."),
        sequenceSameCompanyInSameCampaign: s.boolean("Allow another contact from the same company in this sequence."),
        contactsWithoutOwnershipPermission: s.boolean(
          "Allow contacts without ownership permission when Apollo permits it.",
        ),
        addIfInQueue: s.boolean("Allow contacts currently queued for processing."),
        contactVerificationSkipped: s.boolean("Skip contact verification during enrollment."),
        userId: s.string("User to attribute the enrollment to in Apollo activity logs."),
        status: s.stringEnum("Initial enrollment status. Active enrollment can start sending outreach.", [
          "active",
          "paused",
        ]),
        autoUnpauseAt: s.string("ISO 8601 time to resume enrollment; requires status=paused.", {
          format: "date-time",
        }),
      },
      {
        required: ["sequenceId", "emailAccountIds"],
        anyOf: [{ required: ["contactIds"] }, { required: ["labelNames"] }],
        dependentRequired: { autoUnpauseAt: ["status"] },
        allOf: [
          {
            if: { required: ["autoUnpauseAt"] },
            then: { properties: { status: { const: "paused" } } },
          },
        ],
      },
    ),
    outputSchema: s.requiredObject("Results for add_contacts_to_sequence.", {
      contacts: s.array("Contacts accepted by Apollo.", s.looseObject("An Apollo record.")),
      skippedContactIds: s.looseObject("Contact IDs mapped to Apollo skip reasons."),
      raw: s.looseObject("The complete Apollo response, including skipped records and upstream metadata."),
    }),
  }),
  defineProviderAction("apollo", {
    name: "update_contact_status_in_sequence",
    operationType: "destructive",
    requiredScopes: [],
    description: "Stop, finish, or remove contacts across selected sequences. Does not delete the contact records.",
    inputSchema: s.object(
      "Parameters for update_contact_status_in_sequence.",
      {
        sequenceIds: s.array("Sequence IDs to update.", s.nonEmptyString("An Apollo identifier or label."), {
          minItems: 1,
        }),
        contactIds: s.array("Saved contact IDs to update.", s.nonEmptyString("An Apollo identifier or label."), {
          minItems: 1,
        }),
        mode: s.stringEnum("Whether to mark finished, remove enrollment, or stop progress.", [
          "mark_as_finished",
          "remove",
          "stop",
        ]),
      },
      { required: ["sequenceIds", "contactIds", "mode"] },
    ),
    outputSchema: s.requiredObject("Results for update_contact_status_in_sequence.", {
      raw: s.looseObject("The complete Apollo response, including skipped records and upstream metadata."),
    }),
  }),
];
