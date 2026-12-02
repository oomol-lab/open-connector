import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { successOutput } from "./schemas.ts";
const criacaoGrupoProduto = s.object("Category.", { id: s.integer("ID.") }, { required: ["id"] });
const criacaoUnidadeMedidaEmConversaoUnidadeMedidaProduto = s.object(
  "Unit of measure.",
  { id: s.integer("ID.") },
  { required: ["id"] },
);
const criacaoConversaoUnidadeMedidaProduto = s.object(
  "Unit conversions.",
  {
    fator: s.number("Conversion factor."),
    id_fornecedor: s.array("Supplier ID.", s.string("Supplier ID.")),
    unidade_medida: criacaoUnidadeMedidaEmConversaoUnidadeMedidaProduto,
  },
  { required: ["fator", "unidade_medida"] },
);
const criacaoItemDetalheKitProduto = s.object(
  "Items.",
  {
    id_produto: s.string("Product ID."),
    quantidade: s.number("Quantity."),
    valor_total: s.number("Total amount."),
    valor_unitario: s.number("Unit price."),
  },
  { required: ["id_produto", "quantidade", "valor_total", "valor_unitario"] },
);
const criacaoDetalheKitProduto = s.object(
  "Product kit details.",
  { itens: s.array("Items.", criacaoItemDetalheKitProduto), valor_venda: s.number("Sale price.") },
  { required: ["itens", "valor_venda"] },
);
const criacaoCategoriaEcommerceProduto = s.object(
  "E-commerce category.",
  { id: s.string("ID.") },
  { required: ["id"] },
);
const condicaoDoProdutoNoEcommerce = { ...s.string("Condition."), enum: ["NOVO", "USADO"] };
const criacaoMarcaEcommerceProduto = s.object("Brand.", { id: s.string("ID.") }, { required: ["id"] });
const criacaoEcommerceProduto = s.object(
  "E-commerce details.",
  {
    categoria_ecommerce: criacaoCategoriaEcommerceProduto,
    condicao: condicaoDoProdutoNoEcommerce,
    descricao_adicional: s.string("Additional description."),
    descricao_seo: s.string("SEO description."),
    integracao_ativa: s.boolean("Whether e-commerce integration is active."),
    marca: criacaoMarcaEcommerceProduto,
    titulo_seo: s.string("SEO title."),
    url_seo: s.string("SEO URL."),
  },
  { required: [] },
);
const criacaoEstoqueProduto = s.object(
  "Stock details.",
  {
    custo_medio: s.number("Average cost."),
    estoque_disponivel: s.number("Available stock."),
    estoque_maximo: s.number("Maximum stock."),
    estoque_minimo: s.number("Minimum stock."),
    valor_venda: s.number("Sale price."),
  },
  { required: [] },
);
const criacaoCestFiscalProduto = s.object("CEST tax classification.", { id: s.integer("ID.") }, { required: ["id"] });
const criacaoNcmFiscalProduto = s.object("NCM tax classification.", { id: s.integer("ID.") }, { required: ["id"] });
const origemDoProduto = {
  ...s.string("Origin."),
  enum: [
    "NACIONAL",
    "ESTRANGEIRA_IMPORTACAO_DIRETA",
    "ESTRANGEIRA_ADQUIRIDA_INTERNAMENTE",
    "NACIONAL_IMPORTACAO_SUPERIOR_40",
    "NACIONAL_PRODUCAO_CONFORMIDADE",
    "NACIONAL_IMPORTACAO_INFERIOR_40",
    "ESTRANGEIRA_IMPORTACAO_DIRETA_CAMEX",
    "ESTRANGEIRA_ADQUIRIDA_INTERNAMENTE_CAMEX",
    "NACIONAL_MERCDORIA_BEM_IMPORTACAO_SUPERIOR_70",
  ],
};
const tipoDoProduto = {
  ...s.string("Product type."),
  enum: [
    "MERCADORIA_PARA_REVENDA",
    "MATERIA_PRIMA",
    "EMBALAGEM",
    "PRODUTO_EM_PROCESSO",
    "PRODUTO_ACABADO",
    "SUBPRODUTO",
    "PRODUTO_INTERMEDIARIO",
    "MATERIAL_DE_USO_E_CONSUMO",
    "ATIVO_IMOBILIZADO",
    "SERVICOS",
    "OUTROS_INSUMOS",
    "OUTRAS",
  ],
};
const criacaoUnidadeMedidaFiscalProduto = s.object("Unit of measure.", { id: s.integer("ID.") }, { required: ["id"] });
const criacaoFiscalProduto = s.object(
  "Tax details.",
  {
    cest: criacaoCestFiscalProduto,
    ncm: criacaoNcmFiscalProduto,
    origem: origemDoProduto,
    tipo_produto: tipoDoProduto,
    unidade_medida: criacaoUnidadeMedidaFiscalProduto,
  },
  { required: [] },
);
const formatoDoProduto = { ...s.string("Product format."), enum: ["SIMPLES", "VARIACAO"] };
const criacaoDimensoesPesosProduto = s.object(
  "Weight and dimensions.",
  {
    altura: s.number("Height in centimeters."),
    largura: s.number("Width in centimeters."),
    peso_bruto: s.number("Gross weight in kilograms."),
    peso_liquido: s.number("Net weight in kilograms."),
    profundidade: s.number("Depth in centimeters."),
    volumes: s.integer("Number of packages."),
  },
  { required: [] },
);
const statusDoProduto = { ...s.string("Status."), enum: ["ATIVO", "INATIVO"] };
const criacaoOpcaoProdutoVariacaoProduto = s.object("Options.", { id: s.string("ID.") }, { required: ["id"] });
const criacaoProdutoVariacaoProduto = s.object(
  "Products.",
  {
    codigo_ean: s.string("EAN barcode."),
    codigo_sku: s.string("SKU code.", { maxLength: 20 }),
    nome: s.string("Name."),
    opcoes: s.array("Options.", criacaoOpcaoProdutoVariacaoProduto),
    saldo: s.number("Balance."),
    valor_venda: s.number("Sale price."),
  },
  { required: ["codigo_ean", "codigo_sku", "nome", "opcoes", "saldo", "valor_venda"] },
);
const criacaoOpcaoTipoVariacaoProduto = s.object(
  "Options.",
  { descricao: s.string("Description."), id: s.string("ID.") },
  { required: ["descricao", "id"] },
);
const criacaoTipoVariacaoProduto = s.object(
  "Types.",
  {
    descricao: s.string("Description."),
    opcoes: s.array("Options.", criacaoOpcaoTipoVariacaoProduto),
  },
  { required: ["descricao", "opcoes"] },
);
const criacaoVariacaoProduto = s.object(
  "Product variations.",
  {
    produtos: s.array("Products.", criacaoProdutoVariacaoProduto),
    tipos: s.array("Types.", criacaoTipoVariacaoProduto),
  },
  { required: ["produtos", "tipos"] },
);
const criacaoProduto = s.object(
  "Parameters to create product.",
  {
    ativo: s.boolean("Whether the resource is active."),
    categoria: criacaoGrupoProduto,
    codigo_ean: s.string("EAN barcode."),
    codigo_sku: s.string("SKU code.", { maxLength: 20 }),
    conversoes_unidade_medida: s.array("Unit conversions.", criacaoConversaoUnidadeMedidaProduto),
    descricao: s.string("Description.", { maxLength: 400 }),
    detalhe_kit: criacaoDetalheKitProduto,
    ecommerce: criacaoEcommerceProduto,
    estoque: criacaoEstoqueProduto,
    fiscal: criacaoFiscalProduto,
    formato: formatoDoProduto,
    id_centro_custo: s.string("Cost center ID."),
    nome: s.string("Name.", { maxLength: 100 }),
    pesos_dimensoes: criacaoDimensoesPesosProduto,
    status: statusDoProduto,
    unidade_medida: criacaoUnidadeMedidaFiscalProduto,
    variacao: criacaoVariacaoProduto,
  },
  { required: ["nome"] },
);
const atualizacaoParcialProduto = s.object(
  "Fields to update.",
  {
    cest: s.integer("CEST tax classification."),
    codigo_ean: s.string("EAN barcode."),
    codigo_sku: s.string("SKU code."),
    ncm: s.integer("NCM tax classification."),
    nome: s.string("Name."),
    peso_bruto: s.number("Gross weight in kilograms."),
    peso_liquido: s.number("Net weight in kilograms.", { minimum: 0 }),
    unidade_medida: s.integer("Unit of measure."),
    valor_venda: s.number("Sale price.", { minimum: 0 }),
  },
  { required: [] },
);
export const productActions: ActionDefinition[] = [
  defineProviderAction("conta_azul", {
    name: "list_products",
    description: "List products in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list products.",
      {
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page.", { default: 10 }),
          enum: [10, 20, 50, 100, 200, 500, 1000],
        },
        campo_ordenacao: {
          ...s.string("Sort field.", { default: "NOME" }),
          enum: ["NOME", "CODIGO", "VALOR_VENDA"],
        },
        direcao_ordenacao: {
          ...s.string("Sort direction.", { default: "ASC" }),
          enum: ["ASC", "DESC"],
        },
        busca: s.string("Search text."),
        status: { ...s.string("Status.", { default: "ATIVO" }), enum: ["ATIVO", "INATIVO"] },
        integracao_ecommerce_ativo: {
          ...s.boolean("Filter products with active e-commerce integration."),
          default: false,
        },
        produtos_kit_ativo: { ...s.boolean("Include product kits."), default: false },
        valor_venda_inicial: s.number("Minimum sale price."),
        valor_venda_final: s.number("Maximum sale price."),
        sku: s.string("Exact SKU filter."),
        data_alteracao_de: s.string("Modification range start, ISO 8601 in Sao Paulo time (GMT-3)."),
        data_alteracao_ate: s.string("Modification range end, ISO 8601 in Sao Paulo time (GMT-3)."),
        data_criacao_de: s.string("Creation range start."),
        data_criacao_ate: s.string("Creation range end."),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list products.",
      {
        items: s.array("Records.", s.looseObject("Records.")),
        totalItems: s.integer("Total number of matching records."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "create_product",
    description: "Create product in Conta Azul.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: criacaoProduto,
    outputSchema: s.looseObject(
      "The Conta Azul response for create product.",
      {
        ativo: s.boolean("Whether the resource is active."),
        categoria: s.looseObject("Category."),
        codigo_ean: s.string("EAN barcode."),
        codigo_sku: s.string("SKU code."),
        conversao_unidade_medida: s.array("Unit conversions.", s.looseObject("Unit conversions.")),
        descricao: s.string("Description."),
        detalhe_kit: s.looseObject("Product kit details."),
        ecommerce: s.looseObject("E-commerce details."),
        estoque: s.looseObject("Stock details."),
        fiscal: s.looseObject("Tax details."),
        formato: { ...s.string("Product format."), enum: ["SIMPLES", "VARIACAO"] },
        id: s.string("ID."),
        id_centro_custo: s.string("Cost center ID."),
        id_legado: s.integer("Legacy ID."),
        imagens: s.array("Product images.", s.looseObject("Product images.")),
        nome: s.string("Name."),
        pesos_dimensoes: s.looseObject("Weight and dimensions."),
        status: { ...s.string("Status."), enum: ["ATIVO", "INATIVO"] },
        ultima_atualizacao: s.string("Last update."),
        unidade_medida: s.looseObject("Unit of measure."),
        variacao: s.looseObject("Product variations."),
        versao: s.integer("Current resource version for optimistic concurrency."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "list_product_categories",
    description: "List product categories in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list product categories.",
      {
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page.", { default: 10 }),
          enum: [10, 20, 50, 100, 200, 500, 1000],
        },
        busca_textual: s.string("Search text."),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list product categories.",
      {
        items: s.array("Records.", s.looseObject("Records.")),
        total_items: s.integer("Total number of matching records."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "list_cest_codes",
    description: "List cest codes in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list cest codes.",
      {
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page.", { default: 10 }),
          enum: [10, 20, 50, 100, 200, 500, 1000],
        },
        busca_textual: s.string("Search text."),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list cest codes.",
      {
        items: s.array("Records.", s.looseObject("Records.")),
        total_items: s.integer("Total number of matching records."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "list_ecommerce_categories",
    description: "List ecommerce categories in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list ecommerce categories.",
      { busca_textual: s.string("Search text.") },
      { required: [] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list ecommerce categories.",
      {
        id: s.string("ID."),
        items: s.array("Records.", s.looseObject("Records.")),
        versao: s.integer("Current resource version for optimistic concurrency."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "list_ecommerce_brands",
    description: "List ecommerce brands in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list ecommerce brands.",
      {
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page.", { default: 10 }),
          enum: [10, 20, 50, 100, 200, 500, 1000],
        },
        direcao: { ...s.string("Sort direction.", { default: "ASC" }), enum: ["ASC", "DESC"] },
        busca_textual: s.string("Search text."),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list ecommerce brands.",
      {
        items: s.array("Records.", s.looseObject("Records.")),
        total_items: s.integer("Total number of matching records."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "list_ncm_codes",
    description: "List ncm codes in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list ncm codes.",
      {
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page.", { default: 10 }),
          enum: [10, 20, 50, 100, 200, 500, 1000],
        },
        busca_textual: s.string("Search text."),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list ncm codes.",
      {
        items: s.array("Records.", s.looseObject("Records.")),
        total_items: s.integer("Total number of matching records."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "list_units",
    description: "List units in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to list units.",
      {
        pagina: s.integer("Page number, starting at 1.", { default: 1 }),
        tamanho_pagina: {
          ...s.integer("Number of records per page.", { default: 10 }),
          enum: [10, 20, 50, 100, 200, 500, 1000],
        },
        busca_textual: s.string("Search text."),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject(
      "The Conta Azul response for list units.",
      {
        items: s.array("Records.", s.looseObject("Records.")),
        total_items: s.integer("Total number of matching records."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "get_product",
    description: "Get product in Conta Azul.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Parameters to get product.", { id: s.string("ID.") }, { required: ["id"] }),
    outputSchema: s.looseObject(
      "The Conta Azul response for get product.",
      {
        ativo: s.boolean("Whether the resource is active."),
        categoria: s.looseObject("Category."),
        codigo_ean: s.string("EAN barcode."),
        codigo_sku: s.string("SKU code."),
        conversao_unidade_medida: s.array("Unit conversions.", s.looseObject("Unit conversions.")),
        descricao: s.string("Description."),
        detalhe_kit: s.looseObject("Product kit details."),
        ecommerce: s.looseObject("E-commerce details."),
        estoque: s.looseObject("Stock details."),
        fiscal: s.looseObject("Tax details."),
        formato: { ...s.string("Product format."), enum: ["SIMPLES", "VARIACAO"] },
        id: s.string("ID."),
        id_centro_custo: s.string("Cost center ID."),
        id_legado: s.integer("Legacy ID."),
        imagens: s.array("Product images.", s.looseObject("Product images.")),
        nome: s.string("Name."),
        pesos_dimensoes: s.looseObject("Weight and dimensions."),
        status: { ...s.string("Status."), enum: ["ATIVO", "INATIVO"] },
        ultima_atualizacao: s.string("Last update."),
        unidade_medida: s.looseObject("Unit of measure."),
        variacao: s.looseObject("Product variations."),
        versao: s.integer("Current resource version for optimistic concurrency."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "delete_product",
    description: "Delete product in Conta Azul.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.object("Parameters to delete product.", { id: s.string("ID.") }, { required: ["id"] }),
    outputSchema: successOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "update_product",
    description: "Update product in Conta Azul.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Parameters to update product.",
      { id: s.string("ID."), body: atualizacaoParcialProduto },
      { required: ["id", "body"] },
    ),
    outputSchema: successOutput,
  }),
];
