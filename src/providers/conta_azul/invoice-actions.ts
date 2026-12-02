import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { successOutput } from "./schemas.ts";
const statusDoMDFE = { ...s.string("Status."), enum: ["AUTORIZADO", "ENCERRADO", "CANCELADO"] };
const linkNotaFiscalMdfe = s.object(
  "Parameters to link invoices to manifest.",
  {
    chaves_acesso: s.array("Tax invoice access keys.", s.string("Tax invoice access keys.")),
    identificador: s.string("MDF-e identifier."),
    status: statusDoMDFE,
  },
  { required: ["chaves_acesso", "identificador"] },
);
export const invoiceActions: ActionDefinition[] = [
  defineProviderAction("conta_azul", {
    name: "list_invoices",
    description: "List invoices in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list invoices.",
      {
        data_inicial: s.string("Start date in YYYY-MM-DD format."),
        data_final: s.string("End date in YYYY-MM-DD format."),
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page.", { default: 10 }),
          enum: [10, 20, 50, 100],
        },
        documento_tomador: s.string("Recipient tax document."),
        numero_nota: s.string("Tax invoice number."),
        id_venda: s.string("Sale ID."),
      },
      { required: ["data_inicial", "data_final"] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list invoices.",
      {
        itens: s.array("Items.", s.looseObject("Items.")),
        paginacao: s.looseObject("Pagination details."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "list_service_invoices",
    description: "List service invoices in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list service invoices.",
      {
        pagina: s.integer("Page number, starting at 1.", { minimum: 1, default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page.", { default: 10 }),
          enum: [10, 20, 50, 100],
        },
        data_competencia_de: s.string(
          "Issue date range start in YYYY-MM-DD format; the range must not exceed 15 days.",
          { format: "date" },
        ),
        data_competencia_ate: s.string(
          "Issue date range end in YYYY-MM-DD format; the range must not exceed 15 days.",
          { format: "date" },
        ),
        ids: s.array("IDs.", s.string("IDs.")),
        id_cliente: s.array("Customer ID.", s.string("Customer ID.")),
        numero_venda: s.integer("Sale number."),
        numero_nfse_inicial: s.integer("Minimum NFS-e number."),
        numero_nfse_final: s.integer("Maximum NFS-e number."),
        numero_rps_inicial: s.integer("Minimum RPS number."),
        numero_rps_final: s.integer("Maximum RPS number."),
        status: s.array("Status.", {
          ...s.string("Status."),
          enum: [
            "PENDENTE",
            "PRONTA_ENVIO",
            "AGUARDANDO_RETORNO",
            "EM_ESPERA",
            "EMITINDO",
            "EMITIDA",
            "CANCELADA",
            "FALHA",
            "FALHA_CANCELAMENTO",
            "CORRIGIDA_SUCESSO",
            "AGUARDANDO_CORRECAO",
            "FALHA_CORRECAO",
            "DENEGADA",
            "CANCELAMENTO_MANUAL",
          ],
        }),
        tipo_negociacao: { ...s.string("Negotiation type."), enum: ["VENDA", "CONTRATO"] },
      },
      { required: ["data_competencia_de", "data_competencia_ate"] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list service invoices.",
      {
        itens: s.array("Items.", s.looseObject("Items.")),
        paginacao: s.looseObject("Pagination details."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "link_invoices_to_manifest",
    description: "Link invoices to manifest in Conta Azul.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: linkNotaFiscalMdfe,
    outputSchema: successOutput,
  }),
];
