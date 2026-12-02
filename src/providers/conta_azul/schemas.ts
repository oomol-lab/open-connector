import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
export const idInput: JsonSchema = s.requiredObject("Identify a Conta Azul resource.", {
  id: s.nonEmptyString("The resource ID."),
});
export const emptyInput: JsonSchema = s.requiredObject("No input parameters.", {});
export const pageFields: Record<string, JsonSchema> = {
  pagina: s.integer("Page number, starting at 1.", { minimum: 1, default: 1 }),
  tamanho_pagina: s.integer("Number of records per page.", { minimum: 1, default: 10 }),
};
export const catalogPageFields: Record<string, JsonSchema> = {
  ...pageFields,
  tamanho_pagina: { ...pageFields.tamanho_pagina, enum: [10, 20, 50, 100, 200, 500, 1000] },
};
export const direction: JsonSchema = s.stringEnum("Sort direction.", ["ASC", "DESC"]);
export const status: JsonSchema = s.stringEnum("Whether the resource is active or inactive.", ["ATIVO", "INATIVO"]);
export const successOutput: JsonSchema = s.requiredObject("The operation completed successfully.", {
  success: s.boolean("Whether the operation succeeded."),
});
export const itemOutput: JsonSchema = s.looseObject(
  "Person details returned by Conta Azul.",
  {
    id: s.string("Person ID."),
    nome: s.string("Person name."),
    tipo_pessoa: s.string("Person type."),
    ativo: s.boolean("Whether the person is active."),
    documento: s.string("Tax or identity document."),
    email: s.string("Email addresses."),
    codigo: s.string("Person code."),
    nome_fantasia: s.string("Trading name."),
    nome_empresa: s.string("Company name."),
    cpf: s.string("Individual tax identifier."),
    cnpj: s.string("Company tax identifier."),
    telefone_celular: s.string("Mobile phone."),
    telefone_comercial: s.string("Business phone."),
    perfis: s.array("Person profiles.", s.looseObject("A person profile.")),
    enderecos: s.array("Addresses.", s.looseObject("A person address.")),
    inscricoes: s.array("Tax registrations.", s.looseObject("A tax registration.")),
    contato_cobranca_faturamento: s.looseObject("Billing contact details."),
  },
  { required: [] },
);
export const pageOutput: JsonSchema = s.looseObject(
  "One page of results returned by Conta Azul.",
  {
    items: s.array("Records on this page.", s.looseObject("A returned record.")),
    totalItems: s.integer("Total number of matching records."),
  },
  { required: [] },
);
