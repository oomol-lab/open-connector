import type { ActionDefinition, ActionOperationType, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

type Fields = Record<string, JsonSchema>;
export interface Route {
  action: ActionDefinition;
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  params: string[];
}
interface Options {
  query?: Fields;
  body?: JsonSchema;
  optionalBody?: boolean;
  output?: JsonSchema;
  operation?: ActionOperationType;
}

export const page: Fields = {
  limit: s.integer("Page size (default 100).", { minimum: 1 }),
  offset: s.integer("Records to skip (default 0).", { minimum: 0 }),
};
export const sort: Fields = { orderBy: s.stringEnum("Sort direction.", ["asc", "desc"]), ...page };
export const dates: { dataInicial: JsonSchema; dataFinal: JsonSchema } = {
  dataInicial: s.string("Start date."),
  dataFinal: s.string("End date."),
};
export const name: JsonSchema = s.string("Name.");
export const code: JsonSchema = s.string("Code.");
export const description: JsonSchema = s.string("Description.");
export const id: JsonSchema = s.integer("Record ID.");
export const productId: JsonSchema = s.integer("Product ID.");
export const orderId: JsonSchema = s.integer("Sales order ID.");
export const contactId: JsonSchema = s.integer("Contact ID.");
export const sellerId: JsonSchema = s.integer("Salesperson ID.");
export const taxId: JsonSchema = s.string("Brazilian CPF or CNPJ.");
export const record: JsonSchema = s.looseObject("ERP record.");
export const created: JsonSchema = s.looseObject("Created record.", { id });
export const link: JsonSchema = s.looseObject("Document link.", { link: s.string("Document URL.") });
export const markerFilter: JsonSchema = s.array("Filter by markers.", s.string("Marker."));
export const labels: JsonSchema = s.array(
  "Markers.",
  s.object("Marker.", { descricao: s.nullableString("Description.") }),
);
export const list = (item: JsonSchema = record): JsonSchema =>
  s.looseObject("Page of results.", {
    itens: s.array("Records.", item),
    paginacao: s.looseObject("Pagination.", {
      ...page,
      total: s.integer("Matching record count."),
    }),
  });
export const items = (item: JsonSchema = record): JsonSchema =>
  s.requiredObject("Results.", { items: s.array("Records.", item) });
export const ref = (label: string): JsonSchema => s.requiredObject(label, { id });
export const fields = (props: Fields, required: string[] = []): JsonSchema =>
  s.object("Request body.", props, { required });

export function route(
  name: string,
  description: string,
  method: Route["method"],
  path: string,
  options: Options = {},
): Route {
  const params = path
    .split("/")
    .filter((part) => part.startsWith("{"))
    .map((part) => part.slice(1, -1));
  const properties: Fields = { ...options.query };
  for (const key of params) properties[key] = s.integer("Resource ID for " + key + ".", { minimum: 1 });
  const required = [...params];
  if (options.body) {
    properties.body = options.body;
    if (!options.optionalBody) required.push("body");
  }
  const action = defineProviderAction("olist_tiny", {
    name,
    description,
    operationType: options.operation ?? (method === "GET" ? "read" : method === "DELETE" ? "destructive" : "write"),

    inputSchema: s.object("Request parameters.", properties, { required }),
    outputSchema:
      options.output ??
      (method === "GET"
        ? record
        : s.requiredObject("Completion status.", { success: s.boolean("Request succeeded.") })),
  });
  return { action, method, path, params };
}
