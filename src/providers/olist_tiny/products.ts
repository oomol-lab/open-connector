import type { Route } from "./contract.ts";

import { s } from "../../core/json-schema.ts";
import {
  created,
  dates,
  description,
  fields,
  id,
  items,
  list,
  name,
  page,
  productId,
  record,
  route,
} from "./contract.ts";

const product = "/produtos/{idProduto}";
const variant = product + "/variacoes/{idVariacao}";
const price = s.nullableNumber("Price.");
const promo = s.nullableNumber("Promotional price.");
const prices = fields({
  preco: s.number("Price."),
  precoPromocional: s.nullableNumber("Promotional price. Zero removes it, null or omission keeps it."),
});
const priceResult = s.looseObject("Updated prices.", { preco: price, precoPromocional: promo });
const sku = s.string("Stock keeping unit.");
const gtin = s.nullableString("GTIN.");
const quantity = s.number("Quantity.");
const initial = s.nullableNumber("Opening stock.");
const stock = {
  controlar: s.boolean("Track stock."),
  sobEncomenda: s.boolean("Made to order."),
  minimo: s.nullableNumber("Minimum stock."),
  maximo: s.nullableNumber("Maximum stock."),
  diasPreparacao: s.nullableInteger("Preparation days."),
  localizacao: s.nullableString("Storage location."),
};
const attachment = s.object(
  "Attachment.",
  {
    url: s.nullableString("Attachment URL."),
    externo: s.boolean("Keep an external link instead of importing the file."),
  },
  { required: [] },
);
const attachments = s.array("Up to ten imported and ten external attachments.", attachment);
const attachmentResult = items(
  s.looseObject("Attachment.", {
    id: s.nullableInteger("Attachment ID."),
    url: s.nullableString("Attachment URL."),
    externo: s.nullableBoolean("External link."),
  }),
);
const tagList = s.array(
  "Tags.",
  fields({
    idTag: s.integer("Tag ID."),
    nome: name,
    nomeGrupoTag: s.string("Tag group name."),
    idGrupoTag: s.integer("Tag group ID."),
  }),
);
const parts = s.array(
  "Components.",
  fields({
    produto: s.object(
      "Product reference.",
      { id, tipo: s.nullable(s.stringEnum("Product or service.", ["P", "S"])) },
      { required: ["id"] },
    ),
    quantidade: quantity,
  }),
);
const production = fields({
  produtos: parts,
  etapas: s.array("Manufacturing steps.", s.string("Step.")),
});
const variation = fields({
  sku,
  gtin,
  precos: fields({ preco: price, precoPromocional: promo }),
  estoque: fields({ inicial: initial }),
  grade: s.array(
    "Variant attributes.",
    s.requiredObject("Attribute.", {
      chave: s.string("Attribute name."),
      valor: s.string("Attribute value."),
    }),
  ),
});
const base = {
  sku,
  gtin,
  descricaoComplementar: s.nullableString("Additional description."),
  unidade: s.nullableString("Unit."),
  unidadePorCaixa: s.nullableString("Units per box."),
  ncm: s.nullableString("NCM code."),
  origem: s.nullableInteger("Origin code."),
  codigoEspecificadorSubstituicaoTributaria: s.nullableString("CEST code."),
  garantia: s.nullableString("Warranty."),
  observacoes: s.nullableString("Notes."),
  marca: fields({ id: s.nullableInteger("Brand ID.") }),
  categoria: fields({ id: s.nullableInteger("Category ID.") }),
  precos: fields({
    preco: price,
    precoPromocional: promo,
    precoCusto: s.nullableNumber("Cost price."),
  }),
  dimensoes: s.looseObject("Dimensions."),
  tributacao: s.looseObject("Tax details."),
  seo: s.looseObject("SEO metadata."),
  fornecedores: s.array("Suppliers.", s.looseObject("Supplier.")),
};
const newProduct = s.object(
  "Product to create.",
  {
    ...base,
    descricao: description,
    tipo: s.stringEnum("K kit, S simple, V with variants, F manufactured, M raw material.", ["K", "S", "V", "F", "M"]),
    estoque: fields({ ...stock, inicial: initial }),
    anexos: attachments,
    grade: s.array("Attribute names matching the variants.", s.string("Attribute name.")),
    producao: s.nullable(production),
    kit: parts,
    variacoes: s.array("Variants.", variation),
  },
  {
    required: ["sku", "descricao", "tipo"],
    allOf: [
      { if: { properties: { tipo: { const: "V" } } }, then: { required: ["grade", "variacoes"] } },
      { if: { properties: { tipo: { const: "K" } } }, then: { required: ["kit"] } },
      {
        if: { properties: { tipo: { const: "F" } } },
        then: {
          required: ["producao"],
          properties: {
            producao: {
              type: "object",
              anyOf: [
                { required: ["produtos"], properties: { produtos: { minItems: 1 } } },
                { required: ["etapas"], properties: { etapas: { minItems: 1 } } },
              ],
            },
          },
        },
      },
    ],
  },
);
const summary = s.looseObject("Product.", {
  id: s.nullableInteger("Product ID."),
  sku: s.nullableString("Stock keeping unit."),
  descricao: s.nullableString("Description."),
  precos: record,
  estoque: record,
});
const costs = { precoCusto: s.number("Cost price."), custoMedio: s.number("Average cost.") };
const costData = {
  ...costs,
  data: s.string("Cost date."),
  saldoAtual: s.number("Current balance."),
  saldoAnterior: s.number("Prior balance."),
  impostosRecuperaveis: s.number("Recoverable taxes."),
  precoVenda: s.number("Sale price."),
};
const newCost = {
  ...costs,
  data: s.nullableString("Cost date."),
  saldoAtual: s.nullableNumber("Current balance."),
  saldoAnterior: s.nullableNumber("Prior balance."),
  impostosRecuperaveis: s.nullableNumber("Recoverable taxes."),
  precoVenda: s.nullableNumber("Sale price."),
};
const costEntries = s.array("Cost entries.", fields(newCost, ["precoCusto", "custoMedio"]));
const costUpdates = s.array("Cost updates.", fields({ id, ...costData }, ["id"]));
const priceList = fields({
  descricao: s.nullableString("Description."),
  acrescimoDesconto: s.nullableNumber("Markup or discount."),
  itens: s.array(
    "Price exceptions.",
    fields({ idProduto: s.nullableInteger("Product ID."), preco: price, precoPromocional: promo }),
  ),
});
const balances = {
  saldo: s.number("Stock balance."),
  reservado: s.number("Reserved quantity."),
  disponivel: s.number("Available quantity."),
  depositos: s.array(
    "Warehouses.",
    s.looseObject("Warehouse balance.", {
      id,
      nome: name,
      saldo: s.number("Stock balance."),
      disponivel: s.number("Available quantity."),
    }),
  ),
};
const changed = s.string("Last change from YYYY-MM-DD HH:mm:ss.");
const warehouse = s.looseObject("Warehouse.", {
  id,
  descricao: description,
  padrao: s.boolean("Default warehouse."),
});
const movement = s.stringEnum("B stocktake, E receipt, S issue.", ["B", "E", "S"]);
const category = s.looseObject("Category.", {
  id,
  descricao: description,
  filhas: s.array("Child categories.", record),
});
const search = s.string("Search text.");
export const products: Route[] = [
  route("list_products", "Find products by name, code, GTIN, status or price list.", "GET", "/produtos", {
    query: {
      nome: name,
      codigo: s.string("Product code."),
      gtin: s.integer("GTIN."),
      situacao: s.stringEnum("Active, inactive or deleted.", ["A", "I", "E"]),
      dataCriacao: s.string("Creation time (YYYY-MM-DD HH:mm:ss)."),
      dataAlteracao: changed,
      idListaPreco: s.integer("Price list ID."),
      ...page,
    },
    output: list(summary),
  }),
  route("get_product", "Get product details by ID.", "GET", product, { output: summary }),
  route(
    "create_product",
    "Create a product, kit or manufactured item with its pricing and stock.",
    "POST",
    "/produtos",
    {
      body: newProduct,
      output: s.looseObject("Created product.", {
        id,
        codigo: s.string("Product code."),
        descricao: description,
        variacoes: s.array("Variants.", record),
      }),
    },
  ),
  route("update_product", "Update a product by ID.", "PUT", product, {
    body: fields({ ...base, descricao: description, estoque: fields(stock) }, ["sku", "descricao"]),
  }),
  route("delete_product", "Delete a product. Linked attachments are deleted by default.", "DELETE", product, {
    body: fields({
      excluirAnexosVinculados: s.boolean("Delete linked attachments (defaults to true)."),
    }),
    optionalBody: true,
  }),
  route("list_product_changes", "Inspect the change log for a product.", "GET", product + "/logs-alteracao", {
    query: page,
    output: list(),
  }),
  route("update_product_price", "Update product pricing.", "PUT", product + "/preco", {
    body: prices,
    output: priceResult,
  }),
  route("update_variant_price", "Update variant pricing.", "PUT", variant + "/preco", {
    body: prices,
    output: priceResult,
  }),
  route("create_variant", "Add a product variant.", "POST", product + "/variacoes", {
    body: variation,
    output: created,
  }),
  route("update_variant", "Update a product variant.", "PUT", variant, {
    body: fields({ ...base, estoque: s.nullable(fields(stock)) }, ["sku"]),
  }),
  route("delete_variant", "Delete a product variant.", "DELETE", variant),
  route("get_product_kit", "Get kit components.", "GET", product + "/kit", { output: items() }),
  route("update_product_kit", "Update kit components.", "PUT", product + "/kit", { body: parts }),
  route("get_manufacturing_details", "Get components and manufacturing steps.", "GET", product + "/fabricado", {
    output: s.looseObject("Manufacturing details.", {
      produtos: s.array("Components.", record),
      etapas: s.array("Manufacturing steps.", s.string("Step.")),
    }),
  }),
  route("update_manufacturing_details", "Update components and manufacturing steps.", "PUT", product + "/fabricado", {
    body: production,
  }),
  route("list_product_attachments", "List product images and attachments.", "GET", product + "/anexos", {
    output: attachmentResult,
  }),
  route("add_product_attachments", "Add product images or attachments by URL.", "POST", product + "/anexos", {
    body: attachments,
    output: attachmentResult,
  }),
  route("replace_product_attachments", "Replace all product images and attachments.", "PUT", product + "/anexos", {
    body: attachments,
    output: attachmentResult,
  }),
  route("remove_product_attachment", "Remove an attachment from a product.", "DELETE", product + "/anexos", {
    body: s.requiredObject("Attachment.", { id, externo: s.boolean("External link.") }),
    operation: "write",
  }),
  route("get_product_tags", "Get tags assigned to a product.", "GET", product + "/tags", {
    output: s.looseObject("Product.", {
      id: s.nullable(id),
      tags: s.nullable(s.array("Tags.", s.looseObject("Tag.", { id: s.nullable(id), nome: s.nullable(name) }))),
    }),
  }),
  route("add_product_tags", "Assign product tags.", "POST", product + "/tags", { body: tagList }),
  route("replace_product_tags", "Replace the product tag set.", "PUT", product + "/tags", {
    body: tagList,
  }),
  route("clear_product_tags", "Remove all tags from a product.", "DELETE", product + "/tags", {
    operation: "write",
  }),
  route("list_product_costs", "List product cost entries.", "GET", product + "/custos", {
    query: { ...dates, ...page },
    output: list(),
  }),
  route("list_variant_costs", "List variant cost entries.", "GET", variant + "/custos", {
    query: { ...dates, ...page },
    output: list(),
  }),
  route("add_product_costs", "Record product costs.", "POST", product + "/custos", {
    body: costEntries,
    output: items(),
  }),
  route("add_variant_costs", "Record variant costs.", "POST", variant + "/custos", {
    body: costEntries,
    output: items(),
  }),
  route("update_product_costs", "Update product cost entries.", "PUT", product + "/custos", {
    body: costUpdates,
    output: items(),
  }),
  route("update_variant_costs", "Update variant cost entries.", "PUT", variant + "/custos", {
    body: costUpdates,
    output: items(),
  }),
  route("delete_product_cost", "Delete a product cost entry.", "DELETE", product + "/custos/{idCusto}"),
  route("delete_variant_cost", "Delete a variant cost entry.", "DELETE", variant + "/custos/{idCusto}"),
  route("add_bulk_product_costs", "Record costs for multiple products.", "POST", "/produtos/custos", {
    body: s.array(
      "Cost entries.",
      fields({ ...newCost, idProduto: productId }, ["idProduto", "precoCusto", "custoMedio"]),
    ),
    output: items(),
  }),
  route(
    "add_all_variant_costs",
    "Record costs for every variant of a product.",
    "POST",
    product + "/variacoes/custos",
    { body: s.requiredObject("Cost entry.", costs), output: items() },
  ),
  route("list_stock", "List inventory balances, optionally since a change time.", "GET", "/estoque", {
    query: { dataAlteracao: changed, ...page },
    output: list(s.looseObject("Inventory.", { idProduto: productId, sku, ...balances })),
  }),
  route("get_stock", "Get total and per-warehouse inventory for a product.", "GET", "/estoque/{idProduto}", {
    output: s.looseObject("Inventory.", { id, ...balances }),
  }),
  route("adjust_stock", "Record a stocktake, receipt or issue for a product.", "POST", "/estoque/{idProduto}", {
    body: fields(
      {
        deposito: s.requiredObject("Warehouse.", { id }),
        tipo: movement,
        data: s.nullableString("Movement date."),
        quantidade: quantity,
        precoUnitario: s.number("Unit price."),
        observacoes: s.nullableString("Notes."),
      },
      ["tipo", "quantidade", "precoUnitario"],
    ),
    output: s.looseObject("Stock movement.", { idLancamento: s.integer("Movement ID.") }),
  }),
  route(
    "list_stock_movements",
    "Find product stock movements by date, type or warehouse.",
    "GET",
    "/estoque/{idProduto}/logs-movimentacao",
    {
      query: {
        dataInicio: dates.dataInicial,
        dataFim: dates.dataFinal,
        tipo: movement,
        idDeposito: s.integer("Warehouse ID."),
        ...page,
      },
      output: list(),
    },
  ),
  route("list_warehouses", "List inventory warehouses.", "GET", "/depositos", {
    output: items(warehouse),
  }),
  route("get_warehouse", "Get a warehouse by ID.", "GET", "/depositos/{idDeposito}", {
    output: warehouse,
  }),
  route("list_price_lists", "Find price lists by name.", "GET", "/listas-precos", {
    query: { nome: name, ...page },
    output: list(),
  }),
  route("get_price_list", "Get pricing rules and optional exceptions.", "GET", "/listas-precos/{idListaDePreco}", {
    output: s.looseObject("Price list.", {
      id,
      descricao: s.nullable(description),
      acrescimoDesconto: s.nullableNumber("Markup or discount."),
      excecoes: record,
    }),
    query: { idProduto: productId, incluirExcecoes: s.boolean("Include price exceptions.") },
  }),
  route("create_price_list", "Create a price list.", "POST", "/listas-precos", {
    body: priceList,
    output: created,
  }),
  route("update_price_list", "Update a price list.", "PUT", "/listas-precos/{idListaDePreco}", {
    body: priceList,
  }),
  route(
    "remove_price_exception",
    "Remove a product from a price list.",
    "DELETE",
    "/listas-precos/{idListaDePreco}/produtos/{idProduto}",
    { operation: "write" },
  ),
  route("list_brands", "Find product brands.", "GET", "/marcas", {
    query: { descricao: description, ...page },
    output: list(),
  }),
  route("create_brand", "Create a brand.", "POST", "/marcas", {
    body: s.requiredObject("Brand.", { descricao: description }),
    output: created,
  }),
  route("update_brand", "Rename a brand.", "PUT", "/marcas/{idMarca}", {
    body: s.requiredObject("Brand.", { descricao: description }),
  }),
  route("list_categories", "Get the product category tree.", "GET", "/categorias/todas", {
    output: category,
  }),
  route("get_category", "Get a category and its children.", "GET", "/categorias/{idCategoria}", {
    output: category,
  }),
  route("create_category", "Create a category with optional child categories.", "POST", "/categorias", {
    body: fields(
      {
        descricao: description,
        idCategoriaPai: s.nullableInteger("Parent category ID."),
        filhas: s.array("Child categories.", record),
      },
      ["descricao"],
    ),
    output: created,
  }),
  route("update_category", "Rename or move a category.", "PUT", "/categorias/{idCategoria}", {
    body: fields({
      descricao: s.nullableString("Description."),
      idCategoriaPai: s.nullableInteger("Parent category ID."),
    }),
  }),
  route("delete_category", "Delete a category.", "DELETE", "/categorias/{idCategoria}"),
  route("list_tags", "Search tags by text or group.", "GET", "/tags", {
    query: { pesquisa: search, idGrupo: s.integer("Tag group ID."), ...page },
    output: list(),
  }),
  route("create_tags", "Create product tags.", "POST", "/tags", {
    body: tagList,
    output: s.looseObject("Created tags.", { tags: s.array("Tags.", record) }),
  }),
  route("list_tag_groups", "Search tag groups.", "GET", "/grupos-tags", {
    query: { pesquisa: search, ...page },
    output: list(),
  }),
];
