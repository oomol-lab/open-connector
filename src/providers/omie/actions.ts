import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
const yesNo = (description: string) => s.stringEnum(description, ["S", "N"]);
const clientKeys = {
  codigo_cliente_omie: s.integer("Omie customer or supplier ID.", { minimum: 1 }),
  codigo_cliente_integracao: s.nonEmptyString("Customer integration code from your system.", {
    maxLength: 60,
  }),
};
const productKeys = {
  codigo_produto: s.integer("Omie product ID.", { minimum: 1 }),
  codigo_produto_integracao: s.nonEmptyString("Product integration code from your system.", {
    maxLength: 60,
  }),
  codigo: s.nonEmptyString("Product SKU displayed in Omie.", { maxLength: 60 }),
};
const clientSelector = s.object("Identify a customer or supplier by either ID or integration code.", clientKeys, {
  required: [],
  anyOf: [{ required: ["codigo_cliente_omie"] }, { required: ["codigo_cliente_integracao"] }],
});
const productSelector = s.object("Identify a product by ID, integration code, or SKU.", productKeys, {
  required: [],
  anyOf: Object.keys(productKeys).map((key) => ({ required: [key] })),
});
const tags = s.array(
  "Customer or supplier tags, for example Cliente or Fornecedor.",
  s.requiredObject("One classification tag.", { tag: s.nonEmptyString("Tag name.") }),
);
const clientFields = {
  ...clientKeys,
  razao_social: s.string("Legal name of the customer or supplier.", { maxLength: 60 }),
  nome_fantasia: s.string("Trading name.", { maxLength: 100 }),
  cnpj_cpf: s.string("Brazilian CNPJ or CPF, with or without punctuation.", { maxLength: 20 }),
  email: s.string("Contact email addresses.", { maxLength: 500 }),
  contato: s.string("Contact person's name.", { maxLength: 100 }),
  telefone1_ddd: s.string("Primary phone area code.", { maxLength: 5 }),
  telefone1_numero: s.string("Primary phone number.", { maxLength: 15 }),
  endereco: s.string("Street address.", { maxLength: 60 }),
  endereco_numero: s.string("Street number.", { maxLength: 60 }),
  complemento: s.string("Additional address information.", { maxLength: 60 }),
  bairro: s.string("Neighborhood.", { maxLength: 60 }),
  cidade: s.string("IBGE city code or city name; include the state for a city name.", {
    maxLength: 40,
  }),
  estado: s.string("Brazilian state abbreviation, or EX for a foreign customer.", { maxLength: 2 }),
  cep: s.string("Postal code.", { maxLength: 10 }),
  codigo_pais: s.string("Country code; required by Omie for foreign customers (estado EX)."),
  tags,
  observacao: s.string("Internal notes."),
  recomendacoes: s.looseObject(
    "Billing recommendations using official Omie fields, including codigo_vendedor, numero_parcelas and gerar_boletos.",
  ),
  enderecoEntrega: s.looseObject("Delivery address using official Omie ent-prefixed fields."),
  dadosBancarios: s.looseObject("Bank details using official Omie fields."),
  caracteristicas: s.array(
    "Custom customer characteristics.",
    s.looseObject(
      "Characteristic fields campo and conteudo; omitting conteudo on update removes the characteristic.",
      {
        campo: s.nonEmptyString("Characteristic name."),
        conteudo: s.string("Characteristic value."),
      },
      { required: ["campo"] },
    ),
  ),
};
const productFields = {
  ...productKeys,
  descricao: s.string("Product description.", { maxLength: 120 }),
  unidade: s.string("Registered unit code, for example UN, KG or CX.", { maxLength: 6 }),
  ncm: s.string("Mercosur commodity classification code.", { maxLength: 13 }),
  ean: s.string("EAN/GTIN barcode.", { maxLength: 14 }),
  valor_unitario: s.number("Unit price."),
  codigo_familia: s.integer("Product family ID."),
  tipoItem: s.string("SPED item type, for example 00 for resale goods."),
  peso_liq: s.number("Net weight in kilograms."),
  peso_bruto: s.number("Gross weight in kilograms."),
  descr_detalhada: s.string("Detailed product description."),
  obs_internas: s.string("Internal product notes."),
  bloqueado: yesNo(
    "Whether the product is blocked. On update, send S explicitly to keep it blocked; Omie may otherwise unblock it.",
  ),
  recomendacoes_fiscais: s.looseObject("Fiscal recommendations using official Omie fields."),
  dadosIbpt: s.looseObject("IBPT tax information using official Omie fields."),
};
const pageFields = {
  pagina: s.integer("Page number, starting at 1. Defaults to 1.", { minimum: 1, default: 1 }),
  registros_por_pagina: s.integer("Records per page. Defaults to 50; maximum 100.", {
    minimum: 1,
    maximum: 100,
    default: 50,
  }),
  apenas_importado_api: yesNo("Only records created through the API. Defaults to N."),
  ordem_decrescente: yesNo("Return records in descending ID order."),
  filtrar_por_data_de: s.string("Start date in DD/MM/YYYY format."),
  filtrar_por_data_ate: s.string("End date in DD/MM/YYYY format."),
  filtrar_por_hora_de: s.string("Start time in HH:mm:ss format; used with the date filters."),
  filtrar_por_hora_ate: s.string("End time in HH:mm:ss format; used with the date filters."),
  filtrar_apenas_inclusao: yesNo("Apply the date range to creation dates only."),
  filtrar_apenas_alteracao: yesNo("Apply the date range to modification dates only."),
  exibir_caracteristicas: yesNo("Include custom characteristics."),
  exibir_obs: yesNo("Include notes."),
};
const listClientsInput = s.object(
  "List or filter customers and suppliers, one page at a time.",
  {
    ...pageFields,
    clientesFiltro: s.looseObject(
      "Customer filters are combined with AND. Use tags to distinguish customers and suppliers.",
      {
        ...clientKeys,
        cnpj_cpf: clientFields.cnpj_cpf,
        razao_social: clientFields.razao_social,
        nome_fantasia: clientFields.nome_fantasia,
        inativo: yesNo("Filter inactive (S) or active (N) customers."),
        tags,
      },
    ),
    clientesPorCodigo: s.array(
      "Filter by customer IDs or integration codes; use the same key type throughout.",
      clientSelector,
    ),
  },
  { required: [] },
);
const listProductsInput = s.object(
  "List or filter products, one page at a time.",
  {
    ...pageFields,
    filtrar_apenas_omiepdv: yesNo("Only products configured for Omie PDV. Defaults to N to search the full catalog."),
    filtrar_apenas_familia: s.string("Product family ID to filter by."),
    filtrar_apenas_tipo: s.string("SPED item type to filter by; KT selects kits."),
    filtrar_apenas_descricao: s.string(
      "Description filter: text for exact match, text% for prefix, or %text% for contains. Use at least three characters.",
    ),
    filtrar_apenas_marketplace: yesNo("Only products enabled for marketplaces."),
    filtrar_apenas_pdv: yesNo("Only products enabled for point-of-sale sales."),
    produtosPorCodigo: s.array("Filter by product identifiers; use the same key type throughout.", productSelector),
    caracteristicas: s.array(
      "Filter by product characteristics.",
      s.looseObject(
        "Official characteristic filter fields: nCodCaract, cCodIntCaract or cNomeCaract, and optional cConteudo.",
      ),
    ),
    inativo: yesNo("Filter inactive (S) or active (N) products."),
    ncm: productFields.ncm,
    ean: productFields.ean,
    exibir_tabelas_preco: yesNo("Include price tables."),
    exibir_kit: yesNo("Include kit components."),
    exibir_info_variacoes: yesNo("Include product variation information."),
  },
  { required: [] },
);
function pageOutput(field: string, record: JsonSchema) {
  return s.looseObject("One Omie result page. Request the next pagina until total_de_paginas is reached.", {
    pagina: s.integer("Current page number."),
    total_de_paginas: s.integer("Total number of pages."),
    registros: s.integer("Records in this page."),
    total_de_registros: s.integer("Total matching records."),
    [field]: s.array("Records returned in this page.", record),
  });
}
const clientOutput = s.looseObject("Customer or supplier record, including additional Omie fields.", clientFields);
const productOutput = s.looseObject(
  "Product record, including additional Omie fields. Inventory balance is not provided by this endpoint.",
  productFields,
);
function mutationOutput(keys: Record<string, JsonSchema>) {
  return s.looseObject("Omie operation result with record identifiers and status.", {
    ...keys,
    codigo_status: s.string("Operation status code; 0 indicates success."),
    descricao_status: s.string("Operation status message."),
  });
}
const clientWriteDescription =
  "Customer or supplier fields. Additional official writable cadastro fields are accepted. Use the same integration code for the same external record.";
const productWriteDescription =
  "Product fields. Additional official writable cadastro fields and nested fiscal groups are accepted. This does not change inventory, kit components or active status.";
export const omieActions: ActionDefinition[] = [
  defineProviderAction("omie", {
    name: "list_customers",
    description:
      "List and search Omie customers and suppliers by name, tax ID, tags or modification date, with explicit pagination.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: listClientsInput,
    outputSchema: pageOutput("clientes_cadastro", clientOutput),
  }),
  defineProviderAction("omie", {
    name: "get_customer",
    description: "Get an Omie customer or supplier by ID or integration code.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: clientSelector,
    outputSchema: clientOutput,
  }),
  defineProviderAction("omie", {
    name: "create_customer",
    description: "Create an Omie customer or supplier. Use tags such as Cliente or Fornecedor to classify the record.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.looseObject(clientWriteDescription, clientFields, {
      required: ["codigo_cliente_integracao", "razao_social"],
    }),
    outputSchema: mutationOutput(clientKeys),
  }),
  defineProviderAction("omie", {
    name: "update_customer",
    description:
      "Update an existing Omie customer or supplier. Inactive records must first be reactivated in Omie. Integration code takes precedence when both identifiers are supplied.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.looseObject(clientWriteDescription, clientFields, {
      anyOf: [{ required: ["codigo_cliente_omie"] }, { required: ["codigo_cliente_integracao"] }],
    }),
    outputSchema: mutationOutput(clientKeys),
  }),
  defineProviderAction("omie", {
    name: "delete_customer",
    description: "Delete an Omie customer or supplier identified by ID or integration code.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: clientSelector,
    outputSchema: mutationOutput(clientKeys),
  }),
  defineProviderAction("omie", {
    name: "list_products",
    description:
      "List and search the full Omie product catalog by description, SKU, family or modification date, with explicit pagination.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: listProductsInput,
    outputSchema: pageOutput("produto_servico_cadastro", productOutput),
  }),
  defineProviderAction("omie", {
    name: "get_product",
    description:
      "Get an Omie product by ID, integration code or SKU. Use the inventory API through proxy for stock balances.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: productSelector,
    outputSchema: productOutput,
  }),
  defineProviderAction("omie", {
    name: "create_product",
    description: "Create an Omie product with a stable external integration code and SKU.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.looseObject(productWriteDescription, productFields, {
      required: ["codigo_produto_integracao", "codigo", "descricao", "unidade", "ncm"],
    }),
    outputSchema: mutationOutput(productKeys),
  }),
  defineProviderAction("omie", {
    name: "update_product",
    description:
      "Update an existing Omie product by ID or integration code. Send bloqueado explicitly to preserve a blocked product. This does not update inventory.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.looseObject(productWriteDescription, productFields, {
      anyOf: [{ required: ["codigo_produto"] }, { required: ["codigo_produto_integracao"] }],
    }),
    outputSchema: mutationOutput(productKeys),
  }),
  defineProviderAction("omie", {
    name: "delete_product",
    description: "Delete an Omie product by ID, integration code or SKU.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: productSelector,
    outputSchema: mutationOutput(productKeys),
  }),
];
