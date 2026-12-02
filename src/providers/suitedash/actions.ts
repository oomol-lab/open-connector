import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
const meta = s.stringEnum("Include field definitions in the response metadata.", ["yes"]);
const timestamp = (description: string) =>
  s.string(description, {
    format: "date-time",
    pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}[+-]\\d{2}:\\d{2}$",
  });
const listInput = s.object(
  "CRM list filters. Each call returns one page.",
  {
    page: s.integer("Page number, starting at 1.", { minimum: 1 }),
    createdMin: timestamp("Exclusive creation time lower bound with numeric timezone offset; must precede createdMax."),
    createdMax: timestamp("Exclusive creation time upper bound with numeric timezone offset; must follow createdMin."),
    orderBy: s.stringEnum("Sort by creation time or name, optionally descending.", [
      "created",
      "created.desc",
      "name",
      "name.desc",
    ]),
    meta,
  },
  { required: [] },
);
const pagination = s.looseObject("Pagination supplied by SuiteDash. Use page for the next request.", {
  pageSize: s.integer("Number of items per page."),
  totalPages: s.integer("Total number of pages."),
  totalItems: s.integer("Total number of items."),
  currentPageNumber: s.integer("Current page number."),
  previousPage: s.nullable(s.string("Previous page URL, or null.")),
  nextPage: s.nullable(s.string("Next page URL, or null when no next page exists.")),
});
export const suitedashActions: ActionDefinition[] = [];
for (const [entity, plural, identifierDescription] of [
  ["contact", "contacts", "Contact UID or email address."],
  ["company", "companies", "Company UID or company name."],
] as const) {
  const record = s.looseObject(`SuiteDash ${entity} including account-specific custom fields.`);
  const metadata = s.looseObject("Response metadata and optional field definitions.", {
    pagination,
    attributes: s.nullable(s.looseObject("Account-specific field definitions.")),
  });
  for (const operation of ["list", "get", "meta"]) {
    const name = operation == "list" ? `list_${plural}` : operation == "get" ? `get_${entity}` : `get_${entity}_meta`;
    suitedashActions.push(
      defineProviderAction("suitedash", {
        name,
        operationType: "read",
        requiredScopes: [],
        description:
          operation == "list"
            ? `List one page of SuiteDash ${plural} with creation-date filters, sorting and pagination metadata.`
            : operation == "get"
              ? `Retrieve a SuiteDash ${entity} by ${entity == "contact" ? "UID or email address" : "UID or name"}, including custom fields.`
              : `Retrieve SuiteDash ${entity} field definitions, including account-specific custom fields.`,
        inputSchema:
          operation == "list"
            ? listInput
            : operation == "get"
              ? s.object(
                  `Identify the ${entity} to retrieve.`,
                  {
                    identifier: s.nonEmptyString(identifierDescription),
                    meta,
                  },
                  { optional: ["meta"] },
                )
              : s.requiredObject("No input parameters are required.", {}),
        outputSchema:
          operation == "meta"
            ? s.requiredObject("Field metadata result.", {
                attributes: s.nullable(s.looseObject("Account-specific field definitions.")),
              })
            : s.looseObject(`SuiteDash ${operation == "list" ? plural : entity} response.`, {
                success: s.boolean("Whether SuiteDash reported success."),
                message: s.nullable(s.string("Upstream response message.")),
                data: operation == "list" ? s.array("Records in this page.", record) : record,
                meta: metadata,
              }),
      }),
    );
  }
}
