import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { successOutput } from "./schemas.ts";
const tipoDeDesconto = { ...s.string("Type."), enum: ["PORCENTAGEM", "VALOR"] };
const criarDescontoContrato = s.object(
  "Discount.",
  { tipo: tipoDeDesconto, valor: s.number("Amount.", { minimum: 0 }) },
  { required: ["tipo", "valor"] },
);
const criarComposicaoValorContrato = s.object(
  "Amount breakdown.",
  { desconto: criarDescontoContrato, frete: s.number("Freight amount.", { minimum: 0 }) },
  { required: [] },
);
const tipoDePagamento = {
  ...s.string("Payment type."),
  enum: [
    "BOLETO_BANCARIO",
    "CARTAO_CREDITO",
    "CARTAO_DEBITO",
    "CARTEIRA_DIGITAL",
    "CASHBACK",
    "CHEQUE",
    "CREDITO_LOJA",
    "CREDITO_VIRTUAL",
    "DEPOSITO_BANCARIO",
    "DINHEIRO",
    "OUTRO",
    "DEBITO_AUTOMATICO",
    "CARTAO_CREDITO_VIA_LINK",
    "PIX_PAGAMENTO_INSTANTANEO",
    "PIX_COBRANCA",
    "PROGRAMA_FIDELIDADE",
    "SEM_PAGAMENTO",
    "TRANSFERENCIA_BANCARIA",
    "VALE_ALIMENTACAO",
    "VALE_COMBUSTIVEL",
    "VALE_PRESENTE",
    "VALE_REFEICAO",
  ],
};
const criarCondicaoPagamentoContrato = s.object(
  "Payment terms.",
  {
    dia_vencimento: s.integer("Day of month when payment is due.", { minimum: 1, maximum: 31 }),
    id_conta_financeira: s.string("Financial account ID."),
    primeira_data_vencimento: s.string("First due date in YYYY-MM-DD format."),
    tipo_pagamento: tipoDePagamento,
  },
  { required: ["dia_vencimento", "primeira_data_vencimento", "tipo_pagamento"] },
);
const criarItemVendaContrato = s.object(
  "Items.",
  {
    descricao: s.string("Description.", { maxLength: 500 }),
    id: s.string("ID."),
    quantidade: s.number("Quantity.", { minimum: 0 }),
    valor: s.number("Amount.", { minimum: 0 }),
    valor_custo: s.number("Cost amount."),
  },
  { required: ["id", "quantidade", "valor"] },
);
const tipoExpiracaoRecorrencia = {
  ...s.string("Contract expiration type."),
  enum: ["DATA", "NUNCA"],
};
const tipoFrequenciaRecorrencia = { ...s.string("Billing frequency."), enum: ["MENSAL", "ANUAL"] };
const criarTermosContrato = s.object(
  "Contract terms.",
  {
    data_fim: s.string("Range end date."),
    data_inicio: s.string("Range start date."),
    dia_emissao_venda: s.integer("Day of month to issue the sale.", { minimum: 1, maximum: 31 }),
    intervalo_frequencia: s.integer("Number of periods between charges.", {
      minimum: 1,
      maximum: 60,
    }),
    numero: s.integer("Number.", { minimum: 1 }),
    tipo_expiracao: tipoExpiracaoRecorrencia,
    tipo_frequencia: tipoFrequenciaRecorrencia,
  },
  {
    required: [
      "data_fim",
      "data_inicio",
      "dia_emissao_venda",
      "intervalo_frequencia",
      "numero",
      "tipo_expiracao",
      "tipo_frequencia",
    ],
  },
);
const criarContrato = s.object(
  "Parameters to create contract.",
  {
    composicao_de_valor: criarComposicaoValorContrato,
    condicao_pagamento: criarCondicaoPagamentoContrato,
    id_categoria: s.string("Category ID."),
    id_centro_custo: s.string("Cost center ID."),
    id_cliente: s.string("Customer ID."),
    id_vendedor: s.string("Salesperson ID."),
    itens: s.array("Items.", criarItemVendaContrato, { minItems: 1 }),
    observacoes: s.string("Notes."),
    observacoes_pagamento: s.string("Payment and tax invoice notes."),
    termos: criarTermosContrato,
  },
  { required: ["condicao_pagamento", "id_cliente", "itens", "termos"] },
);
export const contractActions: ActionDefinition[] = [
  defineProviderAction("conta_azul", {
    name: "list_contracts",
    description: "List contracts in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list contracts.",
      {
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: s.integer("Number of records per page.", { maximum: 50, default: 10 }),
        campo_ordenado_ascendente: {
          ...s.string("Ascending sort field; takes precedence over descending sort."),
          enum: ["DATA_INICIO", "DATA_FIM"],
        },
        campo_ordenado_descendente: {
          ...s.string("Descending sort field; omit the ascending sort field when used."),
          enum: ["DATA_INICIO", "DATA_FIM"],
        },
        busca_textual: s.string("Search text."),
        cliente_id: s.array("Customer IDs.", s.string("Customer IDs.")),
        data_inicio: s.string("Range start date."),
        data_fim: s.string("Range end date."),
        tipo_pagamento: s.array("Payment type.", {
          ...s.string("Payment type."),
          enum: [
            "BOLETO_BANCARIO",
            "CARTAO_CREDITO",
            "CARTAO_DEBITO",
            "CARTEIRA_DIGITAL",
            "CASHBACK",
            "CHEQUE",
            "CREDITO_LOJA",
            "CREDITO_VIRTUAL",
            "DEPOSITO_BANCARIO",
            "DINHEIRO",
            "OUTRO",
            "DEBITO_AUTOMATICO",
            "LINK_PAGAMENTO",
            "PIX_PAGAMENTO_INSTANTANEO",
            "COBRANCA_PIX",
            "PROGRAMA_FIDELIDADE",
            "SEM_PAGAMENTO",
            "TRANSFERENCIA_BANCARIA",
            "VALE_ALIMENTACAO",
            "VALE_COMBUSTIVEL",
            "VALE_REFEICAO",
          ],
        }),
        status: {
          ...s.string("Status."),
          enum: ["TODOS", "ATIVO", "INATIVO", "PROXIMO_AO_VENCIMENTO"],
        },
      },
      { required: ["data_inicio", "data_fim"] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list contracts.",
      {
        itens: s.array("Items.", s.looseObject("Items.")),
        itens_totais: s.integer("Total number of matching records."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "create_contract",
    description: "Create contract in Conta Azul.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: criarContrato,
    outputSchema: s.looseObject(
      "The Conta Azul response for create contract.",
      { id: s.string("ID."), id_legado: s.integer("Legacy ID."), id_venda: s.string("Sale ID.") },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "get_next_contract_number",
    description: "Get next contract number in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Parameters to get next contract number.", {}, { required: [] }),
    outputSchema: s.integer("The Conta Azul response for get next contract number."),
  }),
  defineProviderAction("conta_azul", {
    name: "get_contract",
    description: "Get contract in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Parameters to get contract.", { id: s.string("ID.") }, { required: ["id"] }),
    outputSchema: s.looseObject(
      "The Conta Azul response for get contract.",
      {
        cliente: s.looseObject("Customer details."),
        composicao_valor: s.looseObject("Amount breakdown."),
        condicao_pagamento: s.looseObject("Payment terms."),
        configuracao_recorrencia: s.looseObject("Recurrence configuration."),
        data_proxima_emissao: s.string("Next issue date."),
        data_proximo_vencimento: s.string("Next due date."),
        data_ultima_emissao: s.string("Last issue date."),
        id: s.string("ID."),
        id_proxima_venda_agendada: s.string("Next scheduled sale ID."),
        id_ultima_venda_confirmada: s.string("Last confirmed sale ID."),
        local_prestacao_servico: s.looseObject("Service delivery location."),
        observacoes: s.string("Notes."),
        status: { ...s.string("Status."), enum: ["ATIVO", "INATIVO", "DELETADO"] },
        termos: s.looseObject("Contract terms."),
        vendedor: s.looseObject("Salesperson details."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "delete_contract",
    description: "Delete contract in Conta Azul.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.object("Parameters to delete contract.", { id: s.string("ID.") }, { required: ["id"] }),
    outputSchema: successOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "terminate_contract",
    description: "Terminate contract in Conta Azul.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.object("Parameters to terminate contract.", { id: s.string("ID.") }, { required: ["id"] }),
    outputSchema: successOutput,
  }),
];
