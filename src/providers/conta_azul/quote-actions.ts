import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { successOutput } from "./schemas.ts";
const tipoDeDesconto = { ...s.string("Type."), enum: ["PORCENTAGEM", "VALOR"] };
const criarDescontoOrcamento = s.object(
  "Discount.",
  { tipo: tipoDeDesconto, valor: s.number("Amount.", { minimum: 0 }) },
  { required: [] },
);
const criarComposicaoValorOrcamento = s.object(
  "Amount breakdown.",
  { desconto: criarDescontoOrcamento, frete: s.number("Freight amount.", { minimum: 0 }) },
  { required: [] },
);
const criarItemOrcamento = s.object(
  "Items.",
  {
    id: s.string("ID."),
    quantidade: s.number("Quantity."),
    valor: s.number("Amount."),
    valor_custo: s.number("Cost amount."),
  },
  { required: ["id"] },
);
const criarOrcamento = s.object(
  "Parameters to create quote.",
  {
    composicao_de_valor: criarComposicaoValorOrcamento,
    data_orcamento: s.string("Quote date in YYYY-MM-DD format."),
    data_validade: s.string("Expiration date in YYYY-MM-DD format."),
    descricao: s.string("Description."),
    id_cliente: s.string("Customer ID."),
    id_vendedor: s.string("Salesperson ID."),
    itens: s.array("Items.", criarItemOrcamento, { minItems: 1 }),
    observacoes: s.string("Notes."),
    observacoes_pagamento: s.string("Payment and tax invoice notes."),
    previsao_entrega: s.string("Expected delivery."),
  },
  { required: ["data_orcamento", "data_validade", "id_cliente", "itens"] },
);
const exclusaoLoteOrcamento = s.object(
  "Parameters to delete quotes.",
  { ids: s.array("IDs.", s.string("IDs."), { minItems: 1, maxItems: 10 }) },
  { required: ["ids"] },
);
export const quoteActions: ActionDefinition[] = [
  defineProviderAction("conta_azul", {
    name: "list_quotes",
    description: "List quotes in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list quotes.",
      {
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: s.integer("Number of records per page.", { default: 10 }),
        campo_ordenado_ascendente: {
          ...s.string("Ascending sort field; takes precedence over descending sort."),
          enum: ["DATA", "NUMERO", "CLIENTE"],
        },
        campo_ordenado_descendente: {
          ...s.string("Descending sort field; omit the ascending sort field when used."),
          enum: ["DATA", "NUMERO", "CLIENTE"],
        },
        termo_busca: s.string("Search by customer name, email, or sale number."),
        data_inicio: s.string("Range start date."),
        data_fim: s.string("Range end date."),
        data_criacao_de: s.string("Creation range start."),
        data_criacao_ate: s.string("Creation range end."),
        data_alteracao_de: s.string("Modification range start, ISO 8601 in Sao Paulo time (GMT-3)."),
        data_alteracao_ate: s.string("Modification range end, ISO 8601 in Sao Paulo time (GMT-3)."),
        ids_vendedores: s.array("Salesperson IDs.", s.string("Salesperson IDs.")),
        ids_clientes: s.array("Customer IDs.", s.string("Customer IDs.")),
        ids_natureza_operacao: s.array("Operation nature IDs.", s.string("Operation nature IDs.")),
        ids_categorias: s.array("Category IDs.", s.string("Category IDs.")),
        ids_produtos: s.array("Product IDs.", s.string("Product IDs.")),
        situacoes: s.array("States.", {
          ...s.string("States."),
          enum: ["ORCAMENTO", "ORCAMENTO_ACEITO", "ORCAMENTO_RECUSADO"],
        }),
        origens: s.array("Origins.", s.string("Origins.")),
        numeros: s.array("Numbers.", s.integer("Numbers.")),
        ids_legado_donos: s.array("Legacy owner IDs.", s.integer("Legacy owner IDs.")),
        ids_legado_clientes: s.array("Legacy customer IDs.", s.integer("Legacy customer IDs.")),
        ids_legado_produtos: s.array("Legacy product IDs.", s.integer("Legacy product IDs.")),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list quotes.",
      {
        itens: s.array("Items.", s.looseObject("Items.")),
        total_itens: s.integer("Total number of matching records."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "create_quote",
    description: "Create quote in Conta Azul.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: criarOrcamento,
    outputSchema: s.looseObject("The Conta Azul response for create quote.", { id: s.string("ID.") }, { required: [] }),
  }),
  defineProviderAction("conta_azul", {
    name: "delete_quotes",
    description: "Delete quotes in Conta Azul.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: exclusaoLoteOrcamento,
    outputSchema: successOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "get_quote",
    description: "Get quote in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Parameters to get quote.", { id: s.string("ID.") }, { required: ["id"] }),
    outputSchema: s.looseObject(
      "The Conta Azul response for get quote.",
      {
        composicao_de_valor: s.looseObject("Amount breakdown."),
        data_orcamento: s.string("Quote date in YYYY-MM-DD format."),
        data_validade: s.string("Expiration date in YYYY-MM-DD format."),
        descricao: s.string("Description."),
        id: s.string("ID."),
        id_cliente: s.string("Customer ID."),
        id_vendedor: s.string("Salesperson ID."),
        itens: s.array("Items.", s.looseObject("Items.")),
        numero: s.integer("Number."),
        observacoes: s.string("Notes."),
        observacoes_pagamento: s.string("Payment and tax invoice notes."),
        previsao_entrega: s.string("Expected delivery."),
        situacao: {
          ...s.string("State."),
          enum: ["ORCAMENTO", "ORCAMENTO_ACEITO", "ORCAMENTO_RECUSADO"],
        },
        versao: s.integer("Current resource version for optimistic concurrency."),
      },
      { required: [] },
    ),
  }),
];
