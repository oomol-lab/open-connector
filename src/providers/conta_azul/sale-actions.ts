import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
const itemKitRequest = s.object(
  "Kit items.",
  {
    id_produto: s.string("Product ID.", { format: "uuid" }),
    id_kit: s.string("Kit ID.", { format: "uuid" }),
    quantidade: s.number("Quantity."),
    valor: s.number("Amount."),
  },
  { required: ["id_produto", "id_kit", "quantidade", "valor"] },
);
const itemVendaRequest = s.object(
  "Items.",
  {
    descricao: s.string("Description."),
    quantidade: s.number("Quantity."),
    valor: s.number("Amount."),
    id: s.string("ID.", { format: "uuid" }),
    valor_custo: s.number("Cost amount."),
    itens_kit: s.array("Kit items.", itemKitRequest),
  },
  { required: ["id", "quantidade", "valor"] },
);
const discountMonolithTranslatedDTO = s.object(
  "Discount.",
  { tipo: { ...s.string("Type."), enum: ["PORCENTAGEM", "VALOR"] }, valor: s.number("Amount.") },
  { required: ["tipo", "valor"] },
);
const valorComposicaoRequest = s.object(
  "Amount breakdown.",
  { frete: s.number("Freight amount."), desconto: discountMonolithTranslatedDTO },
  { required: [] },
);
const parcelaRequest = s.object(
  "Installments.",
  {
    data_vencimento: s.string("Due date.", { format: "date" }),
    valor: s.number("Amount."),
    descricao: s.string("Description."),
  },
  { required: ["data_vencimento", "valor"] },
);
const condicaoPagamentoRequest = s.object(
  "Payment terms.",
  {
    tipo_pagamento: {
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
        "VALE_PRESENTE",
        "VALE_REFEICAO",
      ],
    },
    id_conta_financeira: s.string("Financial account ID.", { format: "uuid" }),
    opcao_condicao_pagamento: s.string("Payment terms option."),
    nsu: s.string("Payment transaction identifier (NSU)."),
    parcelas: s.array("Installments.", parcelaRequest),
  },
  { required: ["opcao_condicao_pagamento", "parcelas"] },
);
const vendaParaEdicaoRequest = s.object(
  "Fields to update.",
  {
    id_cliente: s.string("Customer ID.", { format: "uuid" }),
    id_vendedor: s.string("Salesperson ID.", { format: "uuid" }),
    numero: s.integer("Number."),
    data_venda: s.string("Sale date.", { format: "date" }),
    situacao: {
      ...s.string("State."),
      enum: ["EM_ANDAMENTO", "APROVADO", "FATURADO", "CANCELADO"],
    },
    observacoes: s.string("Notes."),
    observacoes_pagamento: s.string("Payment and tax invoice notes."),
    id_natureza_operacao: s.string("Operation nature ID.", { format: "uuid" }),
    versao: s.integer("Current resource version for optimistic concurrency."),
    itens: s.array("Items.", itemVendaRequest),
    composicao_de_valor: valorComposicaoRequest,
    condicao_pagamento: condicaoPagamentoRequest,
  },
  {
    required: ["versao", "id_cliente", "numero", "situacao", "data_venda", "itens", "condicao_pagamento"],
  },
);
const criacaoVendaRequest = s.object(
  "Parameters to create sale.",
  {
    id_cliente: s.string("Customer ID.", { format: "uuid" }),
    numero: s.integer("Number."),
    situacao: { ...s.string("State."), enum: ["EM_ANDAMENTO", "APROVADO"] },
    data_venda: s.string("Sale date.", { format: "date" }),
    id_categoria: s.string("Category ID.", { format: "uuid" }),
    id_centro_custo: s.string("Cost center ID.", { format: "uuid" }),
    id_vendedor: s.string("Salesperson ID.", { format: "uuid" }),
    observacoes: s.string("Notes."),
    observacoes_pagamento: s.string("Payment and tax invoice notes."),
    itens: s.array("Items.", itemVendaRequest),
    composicao_de_valor: valorComposicaoRequest,
    condicao_pagamento: condicaoPagamentoRequest,
  },
  { required: ["id_cliente", "numero", "situacao", "data_venda", "itens", "condicao_pagamento"] },
);
const exclusaoLote = s.object(
  "Parameters to delete sales.",
  { ids: s.array("IDs.", s.string("IDs.", { format: "uuid" }), { minItems: 1, maxItems: 10 }) },
  { required: ["ids"] },
);
export const saleActions: ActionDefinition[] = [
  defineProviderAction("conta_azul", {
    name: "list_salespeople",
    description: "List salespeople in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Parameters to list salespeople.", {}, { required: [] }),
    outputSchema: s.array(
      "The Conta Azul response for list salespeople.",
      s.looseObject("The Conta Azul response for list salespeople."),
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "get_sale",
    description: "Get sale in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Parameters to get sale.", { id: s.string("ID.") }, { required: ["id"] }),
    outputSchema: s.looseObject(
      "The Conta Azul response for get sale.",
      {
        cliente: s.looseObject("Customer details."),
        evento_financeiro: s.looseObject("Financial event."),
        notificacao: s.looseObject("Notification."),
        natureza_operacao: s.looseObject("Operation nature."),
        venda: s.looseObject("Sale."),
        vendedor: s.looseObject("Salesperson details."),
        contrato: s.looseObject("Contract details."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "update_sale",
    description: "Update sale in Conta Azul.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to update sale.",
      { id: s.string("ID."), body: vendaParaEdicaoRequest },
      { required: ["id", "body"] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for update sale.",
      { id: s.string("ID."), id_legado: s.integer("Legacy ID.") },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "list_sales",
    description: "List sales in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list sales.",
      {
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page."),
          enum: [10, 20, 50, 100, 200, 500, 1000],
        },
        campo_ordenado_ascendente: {
          ...s.string("Ascending sort field; takes precedence over descending sort."),
          enum: ["NUMERO", "CLIENTE", "DATA"],
        },
        campo_ordenado_descendente: {
          ...s.string("Descending sort field; omit the ascending sort field when used."),
          enum: ["NUMERO", "CLIENTE", "DATA"],
        },
        termo_busca: s.string("Search by customer name, email, or sale number."),
        data_inicio: s.string("Range start date.", { format: "date" }),
        data_fim: s.string("Range end date.", { format: "date" }),
        data_criacao_de: s.string("Creation range start.", { format: "date" }),
        data_criacao_ate: s.string("Creation range end.", { format: "date" }),
        data_alteracao_de: s.string("Modification range start, ISO 8601 in Sao Paulo time (GMT-3)."),
        data_alteracao_ate: s.string("Modification range end, ISO 8601 in Sao Paulo time (GMT-3)."),
        ids_vendedores: s.array("Salesperson IDs.", s.string("Salesperson IDs.", { format: "uuid" })),
        ids_clientes: s.array("Customer IDs.", s.string("Customer IDs.", { format: "uuid" })),
        ids_natureza_operacao: s.array("Operation nature IDs.", s.string("Operation nature IDs.", { format: "uuid" })),
        situacoes: s.array("States.", s.string("States.")),
        tipos: s.array("Types.", s.string("Types.")),
        origens: s.array("Origins.", s.string("Origins.")),
        numeros: s.array("Numbers.", s.integer("Numbers.")),
        ids_categorias: s.array("Category IDs.", s.string("Category IDs.", { format: "uuid" })),
        ids_produtos: s.array("Product IDs.", s.string("Product IDs.", { format: "uuid" })),
        pendente: s.boolean("Filter pending sales."),
        totais: s.string("Sales total category: WAITING_APPROVED, APPROVED, CANCELED, or ALL."),
        ids_legado_donos: s.array("Legacy owner IDs.", s.integer("Legacy owner IDs.")),
        ids_legado_clientes: s.array("Legacy customer IDs.", s.integer("Legacy customer IDs.")),
        ids_legado_produtos: s.array("Legacy product IDs.", s.integer("Legacy product IDs.")),
        ids_legado_categorias: s.array("Legacy category IDs.", s.integer("Legacy category IDs.")),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list sales.",
      {
        totais: s.looseObject("Sales total category: WAITING_APPROVED, APPROVED, CANCELED, or ALL."),
        quantidades: s.looseObject("Quantity totals."),
        total_itens: s.integer("Total number of matching records."),
        itens: s.array("Items.", s.looseObject("Items.")),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "create_sale",
    description: "Create sale in Conta Azul.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: criacaoVendaRequest,
    outputSchema: s.looseObject(
      "The Conta Azul response for create sale.",
      {
        id: s.string("ID."),
        id_legado: s.integer("Legacy ID."),
        id_cliente: s.string("Customer ID."),
        numero: s.integer("Number."),
        origem: s.string("Origin."),
        id_categoria: s.string("Category ID."),
        data_venda: s.string("Sale date."),
        situacao: s.looseObject("State."),
        pendencia: s.looseObject("Pending issue."),
        valor_composicao: s.looseObject("Amount breakdown."),
        condicao_pagamento: s.looseObject("Payment terms."),
        observacoes: s.string("Notes."),
        id_vendedor: s.string("Salesperson ID."),
        versao: s.integer("Current resource version for optimistic concurrency."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "delete_sales",
    description: "Delete sales in Conta Azul.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: exclusaoLote,
    outputSchema: s.looseObject(
      "The Conta Azul response for delete sales.",
      {
        atualizados: s.integer("Number of deleted records."),
        ignorados: s.integer("Number of ignored records."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "list_sale_items",
    description: "List sale items in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list sale items.",
      {
        id_venda: s.string("Sale ID.", { format: "uuid" }),
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page."),
          enum: [10, 20, 50, 100, 200, 500, 1000],
        },
      },
      { required: ["id_venda"] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list sale items.",
      {
        itens: s.array("Items.", s.looseObject("Items.")),
        itens_totais: s.integer("Total number of matching records."),
        totais: s.looseObject("Sales total category: WAITING_APPROVED, APPROVED, CANCELED, or ALL."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "get_next_sale_number",
    description: "Get next sale number in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Parameters to get next sale number.", {}, { required: [] }),
    outputSchema: s.nullable(s.integer("The Conta Azul response for get next sale number.")),
  }),
];
