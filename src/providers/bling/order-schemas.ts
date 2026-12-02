import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { addressFields } from "./contact-actions.ts";
import { date, enumeration, fields, id, ref } from "./operations.ts";
export const discount: { properties: Record<string, JsonSchema> } = fields(
  "Discount.",
  {
    valor: s.number("Discount amount."),
    unidade: s.stringEnum("REAL currency amount, PERCENTUAL percentage.", ["REAL", "PERCENTUAL"]),
  },
  ["valor"],
);
export const freightParty: { enum: number[] } = enumeration(
  "0 sender, 1 recipient, 2 third party, 3 own sender transport, 4 own recipient transport, 9 no transport.",
  [0, 1, 2, 3, 4, 9],
);
const orderTaxes: { properties: Record<string, JsonSchema> } = fields("Order taxes.", {
  totalICMS: s.number("Total ICMS."),
  totalIPI: s.number("Total IPI."),
});
export const storeRef: { properties: Record<string, JsonSchema> } = fields(
  "Store and business unit.",
  { id, unidadeNegocio: ref },
  ["id"],
);
const saleItemFields: Record<string, JsonSchema> = {
  codigo: s.string("Item SKU."),
  unidade: s.string("Unit of measure."),
  quantidade: s.number("Quantity."),
  desconto: s.number("Discount percentage."),
  valor: s.number("Unit price."),
  aliquotaIPI: s.number("IPI tax rate."),
  descricao: s.string("Item description."),
  descricaoDetalhada: s.string("Detailed description."),
  produto: ref,
  comissao: fields("Sales commission.", {
    base: s.number("Commission base."),
    aliquota: s.number("Commission rate."),
    valor: s.number("Commission amount."),
  }),
  naturezaOperacao: ref,
};
const installmentFields: Record<string, JsonSchema> = {
  id,
  dataVencimento: date,
  valor: s.number("Installment amount."),
  observacoes: s.string("Notes."),
  caut: s.string("Payment authorization code or NSU."),
  formaPagamento: ref,
};
const saleTransport: { properties: Record<string, JsonSchema> } = fields("Shipping details.", {
  fretePorConta: freightParty,
  frete: s.number("Freight amount."),
  quantidadeVolumes: s.integer("Number of packages."),
  pesoBruto: s.number("Gross weight."),
  prazoEntrega: s.integer("Delivery time in days."),
  contato: fields("Carrier contact.", { id, nome: s.string("Carrier name.") }),
  etiqueta: fields("Shipping label address.", {
    ...addressFields,
    nome: s.string("Recipient name."),
    nomePais: s.string("Country name for foreign addresses."),
  }),
  volumes: s.array(
    "Shipping packages.",
    fields(
      "Package.",
      {
        id,
        servico: s.string("Shipping service."),
        codigoRastreamento: s.string("Tracking code."),
      },
      ["servico"],
    ),
  ),
});
const saleFields: Record<string, JsonSchema> = {
  numero: s.integer("Order number."),
  numeroLoja: s.string("Store order number."),
  data: date,
  dataSaida: date,
  dataPrevista: date,
  contato: fields(
    "Customer.",
    {
      id,
      tipoPessoa: s.stringEnum("F individual, J company, E foreign.", ["F", "J", "E"]),
      numeroDocumento: s.string("CPF or CNPJ."),
    },
    ["id"],
  ),
  loja: storeRef,
  numeroPedidoCompra: s.string("Customer purchase order number."),
  outrasDespesas: s.number("Other expenses."),
  observacoes: s.string("Notes."),
  observacoesInternas: s.string("Internal notes."),
  desconto: discount,
  categoria: ref,
  tributacao: orderTaxes,
  transporte: saleTransport,
  vendedor: ref,
  intermediador: fields("Marketplace intermediary.", {
    cnpj: s.string("Intermediary CNPJ."),
    nomeUsuario: s.string("Marketplace username."),
  }),
  taxas: fields("Marketplace fees.", {
    taxaComissao: s.number("Commission rate."),
    custoFrete: s.number("Freight cost."),
    valorBase: s.number("Fee calculation base."),
  }),
};
export const saleBody: { properties: Record<string, JsonSchema> } = fields(
  "Sales order. Supply the date used by your installment-generation settings.",
  {
    ...saleFields,
    itens: s.array("Order items.", fields("Sales item.", saleItemFields, ["quantidade", "valor", "descricao"]), {
      minItems: 1,
    }),
    parcelas: s.array(
      "Installments.",
      fields("Installment.", installmentFields, ["dataVencimento", "valor", "formaPagamento"]),
    ),
  },
  ["contato", "itens"],
);
export const salePatch: JsonSchema = {
  ...fields(
    "Sales order changes. Omitted fields remain unchanged; existing item or installment IDs update entries, omitted IDs add entries.",
    {
      ...saleFields,
      itens: s.array("Item changes.", fields("Item fields to change.", { id, ...saleItemFields })),
      parcelas: s.array("Installment changes.", fields("Installment fields to change.", installmentFields)),
    },
  ),
  minProperties: 1,
};
export const purchaseBody: { properties: Record<string, JsonSchema> } = fields(
  "Purchase order.",
  {
    numero: s.integer("Order number."),
    data: date,
    dataPrevista: date,
    fornecedor: ref,
    situacao: fields("Purchase status; ignored on creation.", {
      id,
      valor: enumeration("0 open, 1 fulfilled, 2 cancelled, 3 in progress.", [0, 1, 2, 3]),
    }),
    ordemCompra: s.string("Purchase order code."),
    observacoes: s.string("Notes."),
    observacoesInternas: s.string("Internal notes."),
    desconto: discount,
    categoria: ref,
    tributacao: fields("Order taxes.", { totalICMS: s.number("Total ICMS.") }),
    transporte: fields("Purchase shipping.", {
      frete: s.number("Freight amount."),
      transportador: s.string("Carrier."),
      fretePorConta: freightParty,
      pesoBruto: s.number("Gross weight."),
      volumes: s.integer("Package count."),
    }),
    itens: s.array(
      "Purchase items.",
      fields(
        "Purchase item.",
        {
          descricao: s.string("Description."),
          codigoFornecedor: s.string("Supplier SKU."),
          unidade: s.string("Unit."),
          valor: s.number("Unit price."),
          quantidade: s.number("Quantity."),
          aliquotaIPI: s.number("IPI rate."),
          descricaoDetalhada: s.string("Detailed description."),
          notaFiscal: fields("Linked invoice.", { id, quantidade: s.number("Linked quantity.") }),
          produto: ref,
        },
        ["descricao", "valor"],
      ),
      { minItems: 1 },
    ),
    parcelas: s.array(
      "Purchase installments.",
      fields(
        "Installment.",
        {
          valor: s.number("Amount."),
          dataVencimento: date,
          observacao: s.string("Notes."),
          formaPagamento: ref,
        },
        ["valor", "dataVencimento"],
      ),
    ),
  },
  ["fornecedor", "itens"],
);
export const quoteBody: { properties: Record<string, JsonSchema> } = fields(
  "Commercial proposal.",
  {
    data: date,
    situacao: s.string("Proposal status."),
    numero: s.integer("Proposal number."),
    contato: ref,
    loja: storeRef,
    desconto: s.number("Discount."),
    outrasDespesas: s.number("Other expenses."),
    garantia: s.integer("Warranty."),
    dataProximoContato: date,
    observacoes: s.string("Notes."),
    observacaoInterna: s.string("Internal notes."),
    totalOutrosItens: s.integer("Other items total."),
    aosCuidadosDe: s.string("Attention to."),
    introducao: s.string("Introduction."),
    prazoEntrega: s.string("Delivery terms."),
    vendedor: ref,
    itens: s.array(
      "Proposal items.",
      fields("Proposal item.", {
        produto: fields("Product.", { id, descricao: s.string("Description.") }),
        codigo: s.string("SKU."),
        unidade: s.string("Unit."),
        quantidade: s.number("Quantity."),
        desconto: s.number("Discount."),
        valor: s.number("Unit price."),
        descricaoDetalhada: s.string("Detailed description."),
      }),
    ),
    parcelas: s.array(
      "Proposal installments.",
      fields("Installment.", {
        numeroDias: s.integer("Days until payment."),
        dataVencimento: date,
        valor: s.number("Amount."),
        observacoes: s.string("Notes."),
        formaPagamento: ref,
      }),
    ),
    transporte: fields("Proposal shipping.", {
      freteModalidade: freightParty,
      frete: s.number("Freight amount."),
      quantidadeVolumes: s.number("Package count."),
      prazoEntrega: s.integer("Delivery days."),
      pesoBruto: s.number("Gross weight."),
      contato: fields("Carrier.", { id, nome: s.string("Name.") }),
    }),
  },
  ["itens", "parcelas"],
);
