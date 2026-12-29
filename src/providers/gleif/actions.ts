import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "gleif";

const leiSchema = s.string("The LEI, a code of 20 letters and digits. Use search_entities to find it.", {
  pattern: "^[A-Z0-9]{18}[0-9]{2}$",
});

const pageInputFields = {
  page: s.positiveInteger("The page of results. Defaults to 1."),
  limit: s.integer("How many entries to return on a page. Defaults to 10.", { minimum: 1, maximum: 100 }),
};
const pageInputNames = ["page", "limit"] as const;

const pageOutputFields = {
  page: s.integer("The page that was returned."),
  pageCount: s.integer("How many pages there are."),
  totalCount: s.integer("How many entries there are in total."),
};

const addressSchema = s.nullable(
  s.requiredObject("An address.", {
    lines: s.array("The street and other address lines.", s.string("An address line.")),
    city: s.nullableString("The city."),
    region: s.nullableString("The ISO 3166-2 code of the state or province, such as US-CA."),
    country: s.nullableString("The ISO 3166-1 code of the country, such as US."),
    postalCode: s.nullableString("The postal code."),
  }),
);

const entitySchema = s.requiredObject("A company or other legal entity.", {
  lei: s.string("The LEI."),
  legalName: s.string("The official name in the language of the registration."),
  otherNames: s.array(
    "Former names, trading names and names in other languages.",
    s.requiredObject("Another name.", {
      name: s.string("The name."),
      type: s.nullableString("The kind of name, such as PREVIOUS_LEGAL_NAME."),
    }),
  ),
  status: s.nullableString("ACTIVE, or INACTIVE for an entity that no longer exists."),
  category: s.nullableString("The kind of entity, such as GENERAL, BRANCH or FUND."),
  jurisdiction: s.nullableString("The country or region whose law applies, such as US-DE."),
  registrationNumber: s.nullableString("The number in the local business register."),
  registrationAuthority: s.nullableString("The GLEIF code of that register, such as RA000598."),
  createdOn: s.nullableString("The day the entity was founded, if known."),
  legalAddress: addressSchema,
  headquartersAddress: addressSchema,
  bics: s.array("The BIC (SWIFT) codes of a bank.", s.string("A BIC.")),
  leiStatus: s.nullableString("The state of the LEI, such as ISSUED or LAPSED if it was not renewed."),
  leiRenewalDate: s.nullableString("The day the LEI has to be renewed."),
  leiUpdatedAt: s.nullableString("When the record was last updated."),
});

const entityPageSchema = s.requiredObject("The entities on this page.", {
  entities: s.array("The entities.", entitySchema),
  ...pageOutputFields,
});

const parentSchema = s.requiredObject("The parent company.", {
  entity: s.nullable(entitySchema),
  reason: s.nullableString(
    "Why there is no parent company, such as NATURAL_PERSONS if people own the entity or NO_KNOWN_PERSON if nobody controls it. A branch reports neither a parent nor a reason.",
  ),
});

export const gleifActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "search_entities",
    operationType: "read",
    description:
      "Find companies and other legal entities by name. Former names and names in other languages count too.",
    inputSchema: s.object(
      "The entity to look for.",
      {
        name: s.nonEmptyString("The name or a part of it, such as Royal Bank of Canada."),
        country: s.string("Only entities with their legal address in this country, as a code such as CA.", {
          pattern: "^[A-Z]{2}$",
        }),
        ...pageInputFields,
      },
      { optional: ["country", ...pageInputNames] },
    ),
    outputSchema: entityPageSchema,
  }),
  defineProviderAction(service, {
    name: "find_by_identifier",
    operationType: "read",
    description: "Find the entity behind a bank code, a security or a number in a business register.",
    inputSchema: s.object(
      "The identifier to look for.",
      {
        type: s.stringEnum("What the identifier is.", ["bic", "isin", "registration_number"]),
        value: s.nonEmptyString(
          "The identifier, such as ROYCCAT2 for a BIC or US0378331005 for an ISIN. Several registers can use the same registration number and a part such as 30000 also finds HRB 30000.",
        ),
        ...pageInputFields,
      },
      { optional: pageInputNames },
    ),
    outputSchema: entityPageSchema,
  }),
  defineProviderAction(service, {
    name: "get_entity",
    operationType: "read",
    description: "Get one entity by its LEI.",
    inputSchema: s.requiredObject("The entity.", { lei: leiSchema }),
    outputSchema: s.requiredObject("The entity.", { entity: entitySchema }),
  }),
  defineProviderAction(service, {
    name: "get_parents",
    operationType: "read",
    description:
      "Get the direct and the ultimate parent company of an entity, or the reason it gave for not having one.",
    inputSchema: s.requiredObject("The entity.", { lei: leiSchema }),
    outputSchema: s.requiredObject("The parent companies.", {
      directParent: parentSchema,
      ultimateParent: parentSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "list_children",
    operationType: "read",
    description: "List the entities that name this one as their parent company.",
    inputSchema: s.object(
      "The parent company.",
      {
        lei: leiSchema,
        level: s.stringEnum(
          "direct for the entities right below it, ultimate for all that have it at the top. Defaults to direct.",
          ["direct", "ultimate"],
        ),
        ...pageInputFields,
      },
      { optional: ["level", ...pageInputNames] },
    ),
    outputSchema: entityPageSchema,
  }),
  defineProviderAction(service, {
    name: "list_isins",
    operationType: "read",
    description: "List the ISINs of the securities that an entity has issued.",
    inputSchema: s.object("The issuer.", { lei: leiSchema, ...pageInputFields }, { optional: pageInputNames }),
    outputSchema: s.requiredObject("The ISINs on this page.", {
      isins: s.array("The ISINs.", s.string("An ISIN.")),
      ...pageOutputFields,
    }),
  }),
];
