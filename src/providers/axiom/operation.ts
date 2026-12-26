import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";

type AxiomInput = Record<string, unknown>;

/** One documented Axiom endpoint and the action that calls it. */
export interface AxiomOperation {
  name: string;
  operationType: ActionDefinition["operationType"];
  description: string;
  /** Token capability that the endpoint checks, as Axiom's API specification writes it, such as `monitors|read`. */
  capability?: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;

  /** GET when absent. */
  method?: "DELETE" | "OPTIONS" | "PATCH" | "POST" | "PUT";
  /**
   * Documented path, with `{input}` for each input that is part of it. Axiom serves `/v2/` on api.axiom.co, and `/v1/`
   * on the edge deployment of the region that holds the data.
   */
  path: string;
  /** Input text that names the dataset of a `/v1/` request. Absent when every region gives the same answer. */
  datasetIn?: (input: AxiomInput) => string;
  /** Turns the input into the parameters that Axiom expects. */
  prepare?: (input: AxiomInput) => AxiomInput;
  /** Parameters that a write sends in the query string. A GET sends all of its parameters there. */
  query?: readonly string[];
  /** Parameter that is the whole JSON body. Otherwise the body is an object of what path and query leave over. */
  body?: string;

  accept?: string;
  /** Reads an answer that is not JSON. */
  parse?: (text: string) => unknown;
  /** Output field that holds the answer. Without it, the answer is empty and the action returns `deleted: true`. */
  result?: string;
  /** What an answer of `null` means. Axiom sends `null` for an empty list. */
  empty?: readonly never[] | Readonly<Record<string, never>>;
  /** Fields of the answer that the output repeats next to `result`. */
  repeats?: readonly string[];
}

/** Return the answer in the output field `result`. */
export function returns(result: string, schema: JsonSchema): Pick<AxiomOperation, "result" | "outputSchema"> {
  return { result, outputSchema: s.actionOutput({ [result]: schema }) };
}

/** Return a list in the output field `result`. */
export function returnsList(
  result: string,
  description: string,
  item: JsonSchema,
): Pick<AxiomOperation, "result" | "empty" | "outputSchema"> {
  return { ...returns(result, s.array(description, item)), empty: [] };
}

export const returnsDeleted: Pick<AxiomOperation, "outputSchema"> = {
  outputSchema: s.actionOutput({ deleted: s.boolean("Whether the delete request completed successfully.") }),
};

export const datasetId: JsonSchema = s.nonEmptyString("The Axiom dataset ID or unique dataset name.");

export const labelColorFields: Record<string, JsonSchema> = {
  type: s.literal("palette"),
  name: s.stringEnum([
    "red",
    "coral",
    "orange",
    "amber",
    "yellow",
    "lime",
    "green",
    "teal",
    "blue",
    "iris",
    "purple",
    "pink",
  ]),
};

/** What a label is, without the resources that carry it. */
export const labelFields: Record<string, JsonSchema> = {
  id: s.string("Label ID, which starts with lbl_."),
  name: s.string("Label name."),
  description: s.nullableString("Label description."),
  color: s.looseObject("Color of the label.", labelColorFields),
};

/** Output fields of a resource that can carry labels. */
export const assignedLabels: Record<string, JsonSchema> = {
  labelIds: s.array("IDs of the assigned labels.", s.string()),
  labelNames: s.array("Names of the assigned labels.", s.string()),
  labels: s.array("The assigned labels. Absent with exclude set to labels.", s.looseObject(labelFields)),
};

/** Input that assigns labels when a resource is saved. */
export const assignLabelIds: JsonSchema = s.stringArray(
  "IDs of the labels that the resource gets. The list replaces the labels that are assigned now, and an empty list removes them. Leave it out to keep them.",
  { maxItems: 500 },
);

export const excludeLabels: JsonSchema = s.stringEnum(
  "Set it to labels to leave the label objects out of the answer. The label IDs stay.",
  ["labels"],
);

export const labelIdFilter: JsonSchema = s.stringArray("Return only what carries all of these label IDs.", {
  minItems: 1,
  maxItems: 500,
});

export const labelNameFilters: Record<string, JsonSchema> = {
  label: s.stringArray("Return only what carries these label names. Upper and lower case are the same.", {
    minItems: 1,
    maxItems: 500,
  }),
  labelMatch: s.stringEnum("Whether one of the names in label is enough (any, the default) or all are needed (all).", [
    "any",
    "all",
  ]),
};
