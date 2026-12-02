import type { ActionDefinition, ActionOperationType, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
export interface BlingOperation {
  name: string;
  description: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  operationType: ActionOperationType;
  query?: Record<string, JsonSchema>;
  requiredQuery?: string[];
  body?: JsonSchema;
  output?: JsonSchema;
  stringIds?: string[];
  asyncLifecycle?: ActionDefinition["asyncLifecycle"];
}
export const id: JsonSchema = s.integer("Resource ID.", { minimum: 1 });
export const ref: JsonSchema = s.requiredObject("Resource reference.", { id });
export const ids: JsonSchema = s.array("Resource IDs.", id, { minItems: 1 });
export const date: JsonSchema = s.string("Date in YYYY-MM-DD format.", { format: "date" });
export const datetime: JsonSchema = s.string("Local date and time in YYYY-MM-DD HH:mm:ss format.");
export const page: { pagina: JsonSchema; limite: JsonSchema } = {
  pagina: s.integer("Page number, starting at 1.", { minimum: 1, default: 1 }),
  limite: s.integer("Records per page.", { minimum: 1, default: 100 }),
};
export const dateRange: { dataInicial: JsonSchema; dataFinal: JsonSchema } = { dataInicial: date, dataFinal: date };
export const changeRange: { dataAlteracaoInicial: JsonSchema; dataAlteracaoFinal: JsonSchema } = {
  dataAlteracaoInicial: datetime,
  dataAlteracaoFinal: datetime,
};
export const creationRange: { dataInclusaoInicial: JsonSchema; dataInclusaoFinal: JsonSchema } = {
  dataInclusaoInicial: datetime,
  dataInclusaoFinal: datetime,
};
export const itemOutput: JsonSchema = s.looseObject("Bling resource response.", {
  data: s.looseObject("Resource details."),
});
export const listOutput: JsonSchema = s.looseObject("Bling collection response.", {
  data: s.array("Returned records.", s.looseObject("Resource details.")),
});
const successOutput: JsonSchema = s.looseObject(
  "Bling operation result; inspect upstream warnings for partial outcomes.",
  {
    success: s.boolean("Whether the HTTP operation succeeded."),
    data: s.unknown("Upstream result and warnings, when returned."),
  },
  { required: ["success"] },
);
export const createdOutput: JsonSchema = s.looseObject("Bling creation response.", {
  data: s.looseObject("Created resource and any upstream warnings.", { id }, { required: [] }),
});
export function fields(
  description: string,
  properties: Record<string, JsonSchema>,
  required: string[] = [],
): { properties: Record<string, JsonSchema> } {
  return { ...s.object(description, properties, { required }), properties };
}
export function enumeration(description: string, values: number[]): { enum: number[] } {
  return { ...s.integer(description), enum: values };
}
export function pathKeys(path: string): string[] {
  return path
    .split("/")
    .filter((part) => part.startsWith("{") && part.endsWith("}"))
    .map((part) => part.slice(1, -1));
}
export function defineBlingAction(operation: BlingOperation): ActionDefinition {
  const keys = pathKeys(operation.path);
  const properties: Record<string, JsonSchema> = {};
  for (const key of keys)
    properties[key] = operation.stringIds?.includes(key) ? s.nonEmptyString("Resource identifier.") : id;
  Object.assign(properties, operation.query);
  if (operation.body) properties.body = operation.body;
  return defineProviderAction("bling", {
    name: operation.name,
    description: operation.description,
    operationType: operation.operationType,
    requiredScopes: [],
    asyncLifecycle: operation.asyncLifecycle,
    inputSchema: fields("Bling action parameters.", properties, [
      ...keys,
      ...(operation.requiredQuery ?? []),
      ...(operation.body ? ["body"] : []),
    ]),
    outputSchema: operation.output ?? (operation.method === "GET" ? itemOutput : successOutput),
  });
}
