import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

export const marketplace: JsonSchema = s.stringEnum("Amazon marketplace code.", [
  "AE",
  "AU",
  "BR",
  "CA",
  "DE",
  "ES",
  "FR",
  "IN",
  "IT",
  "JP",
  "MX",
  "UK",
  "US",
]);

export function includeFields(
  description: string,
  fields: readonly string[],
  options: { minItems?: number } = {},
): JsonSchema {
  return s.array(description, s.stringEnum("One includeFields value.", fields), {
    ...options,
    maxItems: fields.length,
    uniqueItems: true,
  });
}

export function range(description: string): JsonSchema {
  return s.object(
    description,
    {
      min: s.number("Minimum value."),
      max: s.number("Maximum value."),
    },
    { required: [] },
  );
}

const researchOutputSchema = s.requiredObject("Research result returned by the SellerSprite V2 tool.", {
  result: s.unknown("Structured upstream research data. Fields vary by tool; new fields are preserved."),
});

export function researchAction(name: string, description: string, inputSchema: JsonSchema): ActionDefinition {
  return defineProviderAction("sellersprite_mcp", {
    name,
    operationType: "read",
    description,
    requiredScopes: [],
    inputSchema,
    outputSchema: researchOutputSchema,
  });
}
