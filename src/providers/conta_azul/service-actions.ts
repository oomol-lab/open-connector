import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { idInput, pageFields, status, successOutput } from "./schemas.ts";
const serviceType = s.stringEnum("Provided services, purchased services, or both.", ["PRESTADO", "TOMADO", "AMBOS"]);
const serviceOutput = s.looseObject(
  "Service details, including the legacy ID used for batch deletion.",
  {
    id: s.string("Service UUID."),
    id_servico: s.integer("Legacy numeric service ID used by delete_services."),
    codigo: s.string("Service code."),
    descricao: s.string("Service description."),
    custo: s.number("Service cost."),
    preco: s.number("Service price."),
    status: s.string("Service status."),
    tipo_servico: s.string("Service type."),
    codigo_cnae: s.string("Service CNAE code."),
    codigo_municipio_servico: s.string("Service municipality code."),
    id_externo: s.string("External service ID."),
    lei_116: s.string("Law 116 classification."),
    lista_cenario_tributario: s.array("Tax scenarios.", s.looseObject("A tax scenario.")),
    natureza_operacional: s.looseObject("Operation nature."),
  },
  { required: [] },
);
export const serviceActions: ActionDefinition[] = [
  defineProviderAction("conta_azul", {
    name: "list_services",
    description: "List services by name, code, or description.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Service filters.",
      { ...pageFields, busca_textual: s.string("Search by name, code, or description.") },
      { required: [] },
    ),
    outputSchema: s.requiredObject("Service result pages, normalized from the documented page or array of pages.", {
      pages: s.array(
        "Service pages.",
        s.looseObject(
          "A page of services.",
          {
            itens: s.array("Services on this page.", serviceOutput),
            paginacao: s.looseObject("Pagination details."),
          },
          { required: [] },
        ),
      ),
    }),
  }),
  defineProviderAction("conta_azul", {
    name: "get_service",
    description: "Get a service by ID.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: idInput,
    outputSchema: serviceOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "create_service",
    description: "Create a service in the company catalog.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Service details.",
      {
        codigo: s.string("Service code.", { maxLength: 20 }),
        custo: s.number("Service cost."),
        descricao: s.string("Service description.", { minLength: 1, maxLength: 100 }),
        preco: s.number("Service price."),
        status,
        tipo_servico: serviceType,
      },
      { required: ["descricao"] },
    ),
    outputSchema: serviceOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "update_service",
    description: "Update selected service details.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.requiredObject("Service and fields to update.", {
      id: s.nonEmptyString("Service ID."),
      body: s.object(
        "Service fields to update.",
        {
          codigo: s.string("Service code.", { maxLength: 20 }),
          custo: s.number("Service cost.", { minimum: 0 }),
          descricao: s.string("Service description.", { maxLength: 100 }),
          preco: s.number("Service price.", { minimum: 0 }),
          tipo_servico: serviceType,
        },
        { required: [] },
      ),
    }),
    outputSchema: successOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "delete_services",
    description: "Delete services by their numeric IDs.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.requiredObject("Services to delete.", {
      ids: s.array("Numeric service IDs.", s.integer("Service ID.")),
    }),
    outputSchema: successOutput,
  }),
];
