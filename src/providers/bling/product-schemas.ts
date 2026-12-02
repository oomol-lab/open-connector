import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { date, enumeration, fields, id, ref } from "./operations.ts";
export const component: { properties: Record<string, JsonSchema> } = fields(
  "Product component.",
  { produto: ref, quantidade: s.number("Component quantity.") },
  ["produto", "quantidade"],
);
export const structure: { properties: Record<string, JsonSchema> } = fields(
  "Product composition and stock behavior.",
  {
    tipoEstoque: s.stringEnum("F physical, V virtual stock.", ["F", "V"]),
    lancamentoEstoque: s.stringEnum("A product and components, M components, P product.", ["A", "M", "P"]),
    componentes: s.array("Components.", component),
  },
  ["tipoEstoque", "lancamentoEstoque", "componentes"],
);
const productTax: { properties: Record<string, JsonSchema> } = fields("Product tax settings.", {
  origem: s.integer("Origin code."),
  nFCI: s.string("FCI number."),
  ncm: s.string("NCM classification."),
  cest: s.string("CEST classification."),
  codigoListaServicos: s.string("Service list code."),
  spedTipoItem: s.string("SPED item type."),
  codigoItem: s.string("Tax item code."),
  percentualTributos: s.number("Tax percentage."),
  valorBaseStRetencao: s.number("Retained ST base."),
  valorStRetencao: s.number("Retained ST amount."),
  valorICMSSubstituto: s.number("Substitute ICMS amount."),
  codigoExcecaoTipi: s.string("TIPI exception code."),
  classeEnquadramentoIpi: s.string("IPI classification."),
  valorIpiFixo: s.number("Fixed IPI amount."),
  codigoSeloIpi: s.string("IPI seal code."),
  valorPisFixo: s.number("Fixed PIS amount."),
  valorCofinsFixo: s.number("Fixed COFINS amount."),
  codigoANP: s.string("ANP code."),
  descricaoANP: s.string("ANP description."),
  percentualGLP: s.number("LPG percentage."),
  percentualGasNacional: s.number("Domestic gas percentage."),
  percentualGasImportado: s.number("Imported gas percentage."),
  valorPartida: s.number("Starting amount."),
  tipoArmamento: enumeration("0 permitted, 1 restricted weapon use.", [0, 1]),
  descricaoCompletaArmamento: s.string("Weapon description."),
  dadosAdicionais: s.string("Additional invoice item information."),
  grupoProduto: ref,
});
const externalImage = fields(
  "Image hosted at a URL fetched by Bling.",
  { link: s.string("Image URL.", { format: "uri" }) },
  ["link"],
);
const productFields: Record<string, JsonSchema> = {
  id,
  nome: s.string("Product name."),
  codigo: s.string("SKU."),
  preco: s.number("Sale price."),
  tipo: s.stringEnum("P product, S service, N special service.", ["P", "S", "N"]),
  situacao: s.stringEnum("A active, I inactive.", ["A", "I"]),
  formato: s.stringEnum("S simple, V with variations, E composition.", ["S", "V", "E"]),
  descricaoCurta: s.string("Short description."),
  dataValidade: date,
  unidade: s.string("Unit of measure."),
  pesoLiquido: s.number("Net weight in kilograms."),
  pesoBruto: s.number("Gross weight in kilograms."),
  volumes: s.integer("Number of packages."),
  itensPorCaixa: s.number("Items per box."),
  gtin: s.string("Product GTIN."),
  gtinEmbalagem: s.string("Packaging GTIN."),
  tipoProducao: s.stringEnum("P own production, T outsourced.", ["P", "T"]),
  condicao: enumeration("0 unspecified, 1 new, 2 used.", [0, 1, 2]),
  freteGratis: s.boolean("Whether shipping is free."),
  marca: s.string("Brand."),
  descricaoComplementar: s.string("Additional description."),
  linkExterno: s.string("External product link."),
  observacoes: s.string("Notes."),
  descricaoEmbalagemDiscreta: s.string("Discreet packaging description."),
  categoria: ref,
  estoque: fields("Stock settings.", {
    minimo: s.number("Minimum stock."),
    maximo: s.number("Maximum stock."),
    crossdocking: s.integer("Cross-docking days."),
    localizacao: s.string("Storage location."),
  }),
  actionEstoque: s.stringEnum(
    "When converting to variations: Z clears stock; T transfers parent stock to the first variation.",
    ["Z", "T"],
  ),
  dimensoes: fields("Product dimensions.", {
    largura: s.number("Width."),
    altura: s.number("Height."),
    profundidade: s.number("Depth."),
    unidadeMedida: enumeration("0 meters, 1 centimeters, 2 millimeters.", [0, 1, 2]),
  }),
  tributacao: productTax,
  midia: fields("Product media; Bling fetches supplied URLs.", {
    video: fields("Product video.", { url: s.string("Video URL.") }),
    imagens: fields("Product images.", {
      imagensURL: s.array("Image URLs.", externalImage),
    }),
  }),
  linhaProduto: ref,
  estrutura: structure,
  camposCustomizados: s.array(
    "Custom field values.",
    fields(
      "Custom field value.",
      {
        idCampoCustomizado: id,
        idVinculo: id,
        valor: s.string("Value."),
        item: s.string("Option value."),
      },
      ["idCampoCustomizado"],
    ),
  ),
  artigoPerigoso: s.boolean("Whether the product is dangerous goods under ANAC rules."),
  duns: s.array(
    "DUN packaging codes.",
    fields("Packaging code.", { codigo: s.string("DUN code."), quantidade: s.number("Packaging quantity.") }, [
      "codigo",
      "quantidade",
    ]),
  ),
};
const variationFields: Record<string, JsonSchema> = {
  ...productFields,
  formato: s.stringEnum("S simple, E composition.", ["S", "E"]),
  variacao: fields("Variation attributes.", {
    nome: s.string("Variation name."),
    ordem: s.integer("Display order."),
    produtoPai: fields("Parent product.", {
      cloneInfo: s.boolean("Clone parent information."),
    }),
  }),
};
export const productBody: { properties: Record<string, JsonSchema> } = fields(
  "Product details.",
  {
    ...productFields,
    variacoes: s.array(
      "Product variations.",
      fields("Variation details.", variationFields, ["nome", "tipo", "situacao", "formato", "variacao"]),
    ),
  },
  ["nome", "tipo", "situacao", "formato"],
);
export const productPatch: JsonSchema = {
  ...fields("Product fields to change. Existing variation IDs update records; omitted IDs add variations.", {
    ...productFields,
    variacoes: s.array("Variation changes.", fields("Variation fields to change.", variationFields)),
  }),
  minProperties: 1,
};
export const supplierFields: Record<string, JsonSchema> = {
  descricao: s.string("Supplier product description."),
  codigo: s.string("Supplier SKU."),
  precoCusto: s.number("Cost price including allocated freight and taxes."),
  precoCompra: s.number("Purchase price."),
  padrao: s.boolean("Set as default supplier. False does not unset an existing default."),
  garantia: s.integer("Warranty in months."),
};
export const supplierBody: { properties: Record<string, JsonSchema> } = fields(
  "Product supplier link.",
  { ...supplierFields, produto: ref, fornecedor: ref },
  ["produto", "fornecedor"],
);
export const storeBody: { properties: Record<string, JsonSchema> } = fields(
  "Product listing in a store.",
  {
    codigo: s.string("Store SKU."),
    preco: s.number("Price."),
    precoPromocional: s.number("Promotional price."),
    produto: ref,
    loja: ref,
    fornecedorLoja: ref,
    marcaLoja: ref,
    categoriasProdutos: s.array("Product category references.", ref),
  },
  ["codigo", "produto", "loja"],
);
