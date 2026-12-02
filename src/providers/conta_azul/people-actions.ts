import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { createPersonBody, patchPersonBody, replacePersonBody } from "./people-schemas.ts";
import { catalogPageFields, direction, emptyInput, idInput, itemOutput, pageOutput, successOutput } from "./schemas.ts";
export const peopleActions: ActionDefinition[] = [
  defineProviderAction("conta_azul", {
    name: "list_people",
    description: "List customers, suppliers, and carriers with filters and pagination.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Person search filters.",
      {
        ...catalogPageFields,
        tipo_ordenacao: s.stringEnum("Field used for sorting.", ["NOME", "EMAIL", "DOCUMENTO", "ATIVO"]),
        ordem_ordenacao: direction,
        busca: s.string("Search by name or tax document."),
        ids: s.string("Person IDs filter."),
        documentos: s.string("CPF/CNPJ tax documents filter."),
        paises: s.string("Countries filter."),
        cidades: s.string("Cities filter."),
        ufs: s.string("State abbreviations filter."),
        codigos_pessoa: s.string("Person codes filter."),
        emails: s.string("Email addresses filter."),
        tipos_pessoa: s.stringEnum("Person type filter.", ["Física", "Jurídica", "Estrangeira"]),
        nomes: s.string("Person names filter."),
        telefones: s.string("Phone numbers filter."),
        data_criacao_inicio: s.string("Creation range start; requires data_criacao_fim."),
        data_criacao_fim: s.string("Creation range end; requires data_criacao_inicio."),
        data_alteracao_de: s.string("Modification range start, ISO 8601 in Sao Paulo time (GMT-3)."),
        data_alteracao_ate: s.string("Modification range end, ISO 8601 in Sao Paulo time (GMT-3)."),
        tipo_perfil: s.stringEnum("Person profile filter.", ["Cliente", "Fornecedor", "Transportadora"]),
        com_endereco: s.boolean("Include addresses in the results."),
      },
      {
        required: [],
        dependentRequired: {
          data_criacao_inicio: ["data_criacao_fim"],
          data_criacao_fim: ["data_criacao_inicio"],
        },
      },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "get_person",
    description: "Get a person's complete details by ID.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: idInput,
    outputSchema: itemOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "get_connected_company",
    description: "Get the company associated with the current OAuth connection.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInput,
    outputSchema: s.looseObject(
      "Connected company details.",
      {
        id_empresa: s.string("Company ID."),
        nome_fantasia: s.string("Trading name."),
        razao_social: s.string("Legal company name."),
        documento: s.string("Company tax document."),
        email: s.string("Company email."),
        telefone: s.string("Company phone."),
        data_fundacao: s.string("Foundation date."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "create_person",
    description: "Create a customer, supplier, or carrier.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: createPersonBody,
    outputSchema: itemOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "replace_person",
    description: "Replace a person's complete registration details.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.requiredObject("Person and complete replacement details.", {
      id: s.nonEmptyString("Person ID."),
      body: replacePersonBody,
    }),
    outputSchema: itemOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "update_person",
    description: "Update selected person fields, including active status.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.requiredObject("Person and fields to update.", {
      id: s.nonEmptyString("Person ID."),
      body: patchPersonBody,
    }),
    outputSchema: successOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "activate_people",
    description: "Activate up to ten people.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.requiredObject("People to activate.", {
      uuids: s.array("Person IDs.", s.string("Person ID."), { minItems: 1, maxItems: 10 }),
    }),
    outputSchema: s.array("Activation results.", s.looseObject("One activation result.")),
  }),
  defineProviderAction("conta_azul", {
    name: "deactivate_people",
    description: "Deactivate up to ten people.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.requiredObject("People to deactivate.", {
      uuids: s.array("Person IDs.", s.string("Person ID."), { minItems: 1, maxItems: 10 }),
    }),
    outputSchema: s.array("Deactivation results.", s.looseObject("One deactivation result.")),
  }),
  defineProviderAction("conta_azul", {
    name: "delete_people",
    description: "Delete the specified people.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.requiredObject("People to delete.", {
      uuids: s.array("Person IDs.", s.string("Person ID.")),
    }),
    outputSchema: successOutput,
  }),
];
