import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
export const apolloRecord: JsonSchema = s.looseObject("An Apollo record, including additional upstream fields.");
export const apolloRaw: JsonSchema = s.looseObject(
  "The complete Apollo response, including partial results and processing metadata.",
);
const apolloPagination: JsonSchema = s.looseObject("Apollo pagination metadata; use it to request the next page.");
export const pageFields: Record<string, JsonSchema> = {
  page: s.integer("Page number, starting at 1.", { minimum: 1 }),
  perPage: s.integer("Number of records per page.", { minimum: 1 }),
};
export const customFields: JsonSchema = s.record(
  "Workspace custom field IDs mapped to their values.",
  s.unknown("The custom field value accepted by Apollo."),
);
export const rawOutput: JsonSchema = s.requiredObject("Apollo operation result.", { raw: apolloRaw });
export const emptyInput: JsonSchema = s.requiredObject("This action takes no parameters.", {});
export const idList: (description: string, maxItems?: number) => JsonSchema = (
  description: string,
  maxItems?: number,
): JsonSchema => s.array(description, s.nonEmptyString("An Apollo record ID."), { minItems: 1, maxItems });
export const stringList: (description: string) => JsonSchema = (description: string): JsonSchema =>
  s.array(description, s.string("An Apollo field value."));
export function recordOutput(field: string): JsonSchema {
  return s.requiredObject("Apollo record result.", { [field]: apolloRecord, raw: apolloRaw });
}
export function listOutput(field: string): JsonSchema {
  return s.requiredObject("One page of Apollo records and its metadata.", {
    [field]: s.array("The returned Apollo records.", apolloRecord),
    pagination: apolloPagination,
    raw: apolloRaw,
  });
}
