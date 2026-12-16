import type { ProviderActionDefinition } from "../../core/provider-definition.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "quo";

function nonEmptyString(description: string) {
  return s.string(description, { minLength: 1 });
}

function optionalNonEmptyString(description: string) {
  return nonEmptyString(description);
}

function idString(description: string) {
  return nonEmptyString(description);
}

function e164Phone(description: string) {
  return s.string(description, {
    minLength: 3,
    maxLength: 16,
    pattern: "^\\+[1-9]\\d{1,14}$",
  });
}

const looseRecord = s.looseObject("Raw Quo record returned by the API.");

const pageTokenSchema = optionalNonEmptyString("Opaque page token returned by Quo.");

const contactFieldItemSchema = s.object(
  "One named contact field value.",
  {
    name: nonEmptyString("Display name for this contact field."),
    value: s.nullable(nonEmptyString("Value for this contact field.")),
    id: optionalNonEmptyString("Existing field identifier used when updating a contact field."),
  },
  { optional: ["id"] },
);

const customFieldValueSchema = s.anyOf("Value for a Quo contact custom field.", [
  s.array("String values for a multi-value custom field.", nonEmptyString("Custom field item.")),
  nonEmptyString("String or datetime value for a custom field."),
  s.number("Numeric value for a custom field."),
  s.boolean("Boolean value for a custom field."),
  { type: "null", description: "Clear the custom field value." },
]);

const customFieldSchema = s.object(
  "One Quo contact custom field value.",
  {
    key: nonEmptyString("Identifying key for the contact custom field."),
    id: optionalNonEmptyString("Existing custom field identifier used when updating a contact."),
    value: customFieldValueSchema,
  },
  { optional: ["id"] },
);

const contactDefaultFieldsSchema = s.object(
  "Default Quo contact fields.",
  {
    firstName: s.nullable(nonEmptyString("Contact first name.")),
    lastName: s.nullable(optionalNonEmptyString("Contact last name.")),
    company: s.nullable(optionalNonEmptyString("Contact company name.")),
    role: s.nullable(optionalNonEmptyString("Contact role or title.")),
    emails: s.array("Email fields to store on the contact.", contactFieldItemSchema),
    phoneNumbers: s.array("Phone number fields to store on the contact.", contactFieldItemSchema),
  },
  { optional: ["lastName", "company", "role", "emails", "phoneNumbers"] },
);

const contactInputFields = {
  defaultFields: contactDefaultFieldsSchema,
  customFields: s.array("Custom fields to store on the contact.", customFieldSchema),
  createdByUserId: idString("Quo user ID for the user creating the contact."),
  source: optionalNonEmptyString("Contact source identifier, such as public-api or a custom source."),
  sourceUrl: s.string("URL for the contact in the source system.", {
    format: "uri",
    minLength: 1,
    maxLength: 200,
  }),
  externalId: s.nullable(
    s.string("Unique identifier for this contact in an external system.", {
      minLength: 1,
      maxLength: 75,
    }),
  ),
};

const dataRecordOutputSchema = s.object("Quo single-record response payload.", {
  data: looseRecord,
});

const listOutputSchema = s.object(
  "Quo list response payload.",
  {
    data: s.array("Records returned by Quo.", looseRecord),
    nextPageToken: s.nullable(optionalNonEmptyString("Token for the next page when available.")),
  },
  { optional: ["nextPageToken"] },
);

const listContactsInputSchema = s.object(
  "Input parameters for listing Quo contacts.",
  {
    externalIds: s.array(
      "External contact IDs used to filter contacts.",
      s.string("External contact ID.", {
        minLength: 1,
        maxLength: 75,
      }),
      { minItems: 1 },
    ),
    sources: s.array(
      "Contact source names used to filter contacts.",
      s.string("Contact source name.", {
        minLength: 1,
        maxLength: 75,
      }),
      { minItems: 1 },
    ),
    maxResults: s.integer("Maximum number of contacts to return per page.", {
      minimum: 1,
      maximum: 50,
    }),
    pageToken: pageTokenSchema,
  },
  { optional: ["externalIds", "sources", "maxResults", "pageToken"] },
);

const createContactInputSchema = s.object("Input parameters for creating a Quo contact.", contactInputFields, {
  optional: ["customFields", "createdByUserId", "source", "sourceUrl", "externalId"],
});

const updateContactInputSchema = s.object(
  "Input parameters for updating a Quo contact.",
  {
    id: idString("Quo contact ID to update."),
    ...contactInputFields,
  },
  {
    optional: ["defaultFields", "customFields", "createdByUserId", "source", "sourceUrl", "externalId"],
  },
);

const contactIdInputSchema = s.object("Input parameters for reading or deleting a Quo contact.", {
  id: idString("Quo contact ID."),
});

const listMessagesInputSchema = s.object(
  "Input parameters for listing Quo messages in a conversation.",
  {
    phoneNumberId: idString("Quo phone number ID used to send or receive the messages."),
    participants: s.array(
      "External participant phone numbers in E.164 format.",
      e164Phone("Participant phone number in E.164 format."),
      { minItems: 1 },
    ),
    userId: idString("Quo user ID that sent the message."),
    createdAfter: s.dateTime("Only include messages created after this ISO 8601 timestamp."),
    createdBefore: s.dateTime("Only include messages created before this ISO 8601 timestamp."),
    maxResults: s.integer("Maximum number of messages to return per page.", {
      minimum: 1,
      maximum: 100,
    }),
    pageToken: pageTokenSchema,
  },
  {
    optional: ["userId", "createdAfter", "createdBefore", "maxResults", "pageToken"],
  },
);

const messageIdInputSchema = s.object("Input parameters for reading a Quo message.", {
  id: idString("Quo message ID."),
});

const listConversationsInputSchema = s.object(
  "Find Quo conversations, including callers who are not saved contacts.",
  {
    phoneNumbers: s.array("Quo phone number IDs or E.164 numbers.", nonEmptyString("Quo number or ID."), {
      minItems: 1,
      maxItems: 100,
    }),
    userId: idString("Quo user ID."),
    createdAfter: s.dateTime("Only include conversations created after this timestamp."),
    createdBefore: s.dateTime("Only include conversations created before this timestamp."),
    updatedBefore: s.dateTime("Only include conversations updated before this timestamp."),
    excludeInactive: s.boolean("Exclude inactive conversations."),
    updatedAfter: s.dateTime("Only include conversations updated after this timestamp."),
    maxResults: s.integer("Maximum conversations per page.", { minimum: 1, maximum: 100 }),
    pageToken: pageTokenSchema,
  },
  {
    optional: [
      "phoneNumbers",
      "userId",
      "createdAfter",
      "createdBefore",
      "updatedBefore",
      "excludeInactive",
      "updatedAfter",
      "maxResults",
      "pageToken",
    ],
  },
);

const listCallsInputSchema = s.object(
  "List calls between a Quo number and one external participant.",
  {
    phoneNumberId: idString("Quo phone number ID."),
    participants: s.array("External participant in E.164 format.", e164Phone("Participant phone number."), {
      minItems: 1,
      maxItems: 1,
    }),
    userId: idString("Quo user ID. Defaults to the workspace owner."),
    createdAfter: s.dateTime("Only include calls created after this timestamp."),
    createdBefore: s.dateTime("Only include calls created before this timestamp."),
    maxResults: s.integer("Maximum calls per page.", { minimum: 1, maximum: 100 }),
    pageToken: pageTokenSchema,
  },
  { optional: ["userId", "createdAfter", "createdBefore", "maxResults", "pageToken"] },
);

const callIdInputSchema = s.requiredObject("Read content associated with a Quo call.", {
  callId: idString("Quo call ID."),
});

const sendTextMessageInputSchema = s.object(
  "Input parameters for sending a Quo text message.",
  {
    content: s.string("Text content to send.", {
      minLength: 1,
      maxLength: 1600,
    }),
    from: s.anyOf("Quo sender phone number ID or E.164 phone number.", [
      idString("Quo phone number ID."),
      e164Phone("Sender phone number in E.164 format."),
    ]),
    to: s.array("Recipient phone numbers.", e164Phone("Recipient phone number in E.164 format."), {
      minItems: 1,
      maxItems: 1,
    }),
    userId: idString("Quo user ID to send the message as."),
    setInboxStatus: s.stringEnum("Conversation inbox status to set after sending.", ["done"]),
  },
  { optional: ["userId", "setInboxStatus"] },
);

const listPhoneNumbersInputSchema = s.object(
  "Input parameters for listing Quo phone numbers.",
  {
    userId: idString("Only return phone numbers associated with this Quo user ID."),
  },
  { optional: ["userId"] },
);

const phoneNumberIdInputSchema = s.object("Input parameters for reading a Quo phone number.", {
  phoneNumberId: idString("Quo phone number ID."),
});

const listUsersInputSchema = s.object(
  "Input parameters for listing Quo users.",
  {
    maxResults: s.integer("Maximum number of users to return per page.", {
      minimum: 1,
      maximum: 50,
    }),
    pageToken: pageTokenSchema,
  },
  { optional: ["maxResults", "pageToken"] },
);

const userIdInputSchema = s.object("Input parameters for reading a Quo user.", {
  userId: idString("Quo user ID."),
});

export const quoActions: ProviderActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_conversations",
    operationType: "read",
    description:
      "List accessible Quo conversations, including unknown callers, with pagination and an update-time filter.",
    requiredScopes: [],
    inputSchema: listConversationsInputSchema,
    outputSchema: listOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_calls",
    operationType: "read",
    description: "List calls between a Quo phone number and one external participant.",
    requiredScopes: [],
    inputSchema: listCallsInputSchema,
    outputSchema: listOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_call_voicemail",
    operationType: "read",
    description:
      "Read voicemail metadata and the transcript for a call. Quo voicemail error 1200404 returns null data.",
    requiredScopes: [],
    inputSchema: callIdInputSchema,
    outputSchema: s.requiredObject("Voicemail data or null when no voicemail exists for the call.", {
      data: s.nullable(looseRecord),
    }),
  }),
  defineProviderAction(service, {
    name: "get_call_recordings",
    operationType: "read",
    description: "List recording metadata and audio URLs for a Quo call, oldest segment first.",
    requiredScopes: [],
    inputSchema: callIdInputSchema,
    outputSchema: s.requiredObject("Recordings associated with the call.", {
      data: s.array("Recording segments in chronological order.", looseRecord),
    }),
  }),
  defineProviderAction(service, {
    name: "list_phone_numbers",
    operationType: "read",
    description: "List phone numbers in the connected Quo workspace.",
    requiredScopes: [],
    inputSchema: listPhoneNumbersInputSchema,
    outputSchema: listOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_phone_number",
    operationType: "read",
    description: "Get details for a Quo phone number by ID.",
    requiredScopes: [],
    inputSchema: phoneNumberIdInputSchema,
    outputSchema: dataRecordOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_users",
    operationType: "read",
    description: "List users in the connected Quo workspace.",
    requiredScopes: [],
    inputSchema: listUsersInputSchema,
    outputSchema: listOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_user",
    operationType: "read",
    description: "Get details for a Quo user by ID.",
    requiredScopes: [],
    inputSchema: userIdInputSchema,
    outputSchema: dataRecordOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_contacts",
    operationType: "read",
    description: "List contacts in the connected Quo workspace with optional filters.",
    requiredScopes: [],
    inputSchema: listContactsInputSchema,
    outputSchema: listOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_contact",
    operationType: "read",
    description: "Get details for a Quo contact by ID.",
    requiredScopes: [],
    inputSchema: contactIdInputSchema,
    outputSchema: dataRecordOutputSchema,
  }),
  defineProviderAction(service, {
    name: "create_contact",
    operationType: "write",
    description: "Create a contact in the connected Quo workspace.",
    requiredScopes: [],
    inputSchema: createContactInputSchema,
    outputSchema: dataRecordOutputSchema,
  }),
  defineProviderAction(service, {
    name: "update_contact",
    operationType: "write",
    description: "Update a contact in the connected Quo workspace.",
    requiredScopes: [],
    inputSchema: updateContactInputSchema,
    outputSchema: dataRecordOutputSchema,
  }),
  defineProviderAction(service, {
    name: "delete_contact",
    operationType: "destructive",
    description: "Delete a contact from the connected Quo workspace.",
    requiredScopes: [],
    inputSchema: contactIdInputSchema,
    outputSchema: s.object("Quo delete contact response payload.", {
      data: s.nullable(looseRecord),
    }),
  }),
  defineProviderAction(service, {
    name: "list_messages",
    operationType: "read",
    description: "List messages exchanged between a Quo number and conversation participants.",
    requiredScopes: [],
    inputSchema: listMessagesInputSchema,
    outputSchema: listOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_message",
    operationType: "read",
    description: "Get details for a Quo message by ID.",
    requiredScopes: [],
    inputSchema: messageIdInputSchema,
    outputSchema: dataRecordOutputSchema,
  }),
  defineProviderAction(service, {
    name: "send_text_message",
    operationType: "write",
    description: "Send a text message from a Quo phone number.",
    requiredScopes: [],
    inputSchema: sendTextMessageInputSchema,
    outputSchema: dataRecordOutputSchema,
  }),
];
