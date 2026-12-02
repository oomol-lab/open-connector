import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { date, enumeration, fields, id, ref } from "./operations.ts";
export const accountFields: Record<string, JsonSchema> = {
  vencimento: date,
  valor: s.number("Account amount."),
  contato: ref,
  formaPagamento: ref,
  dataEmissao: date,
  numeroDocumento: s.string("Internal document number."),
  competencia: date,
  historico: s.string("Account description."),
  portador: ref,
  categoria: ref,
};
export const recurrence: { properties: Record<string, JsonSchema> } = fields(
  "Recurrence settings; recurrence type is ignored on update.",
  {
    tipo: enumeration(
      "1 once, 2 installments, 3 monthly, 4 every two months, 5 quarterly, 6 semiannual, 7 annual, 8 fortnightly, 9 weekly.",
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
    ),
    considerarDiasUteis: s.boolean("Use business days."),
    diaVencimento: s.integer("Due day of month."),
    numeroParcelas: s.integer("Number of installments."),
    dataLimite: date,
    diaSemanaVencimento: s.integer("Due day of week."),
  },
  ["tipo"],
);
export const receivableFields: Record<string, JsonSchema> = { ...accountFields, vendedor: ref };
export const settlement: { properties: Record<string, JsonSchema> } = fields(
  "Payment settlement. Omit valorRecebido to settle the full account amount.",
  {
    data: date,
    usarDataVencimento: s.boolean("Use the due date as the settlement date."),
    portador: ref,
    categoria: ref,
    historico: s.string("Settlement description."),
    juros: s.number("Interest amount."),
    desconto: s.number("Discount amount."),
    acrescimo: s.number("Surcharge amount."),
    valorRecebido: s.number("Gross settlement amount, including marketplace fees."),
    tarifa: s.number("Payment fee."),
  },
  ["data", "usarDataVencimento", "portador", "categoria", "historico"],
);
export const paymentMethod: { properties: Record<string, JsonSchema> } = fields(
  "Payment method.",
  {
    descricao: s.string("Description."),
    tipoPagamento: enumeration(
      "Brazilian payment type code, such as 1 cash, 3 credit card, 15 boleto, 17 dynamic PIX, 20 static PIX, 99 other.",
      [1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 90, 99],
    ),
    situacao: enumeration("0 inactive, 1 active.", [0, 1]),
    padrao: enumeration("0 not default, 1 default, 2 default for returns.", [0, 1, 2]),
    finalidade: enumeration("1 payments, 2 receipts, 3 both.", [1, 2, 3]),
    juros: s.number("Interest percentage."),
    multa: s.number("Penalty percentage."),
    condicao: s.string("Default payment terms."),
    destino: enumeration("1 payable/receivable, 2 financial ledger, 3 cash and banks.", [1, 2, 3]),
    utilizaDiasUteis: s.boolean("Post on business days."),
    taxas: fields("Payment fees.", {
      aliquota: s.number("Percentage fee."),
      valor: s.number("Fixed fee."),
      prazo: s.integer("Retention days."),
    }),
    dadosCartao: fields(
      "Card settings.",
      {
        bandeira: enumeration("Card network code.", [1, 2, 3, 4, 5, 6, 7, 8, 9, 99]),
        tipo: enumeration("1 TEF, 2 POS.", [1, 2]),
        cnpjCredenciadora: s.string("Acquirer CNPJ."),
        autoLiquidacao: enumeration("0 manual, 1 automatic settlement.", [0, 1]),
      },
      ["bandeira", "tipo"],
    ),
  },
  ["descricao", "tipoPagamento", "finalidade", "destino"],
);
export const cashBody: { properties: Record<string, JsonSchema> } = fields(
  "Cash or bank ledger entry.",
  {
    id,
    data: date,
    valor: s.number("Entry amount."),
    debCred: s.stringEnum("C credit, D debit.", ["C", "D"]),
    competencia: date,
    observacoes: s.string("Notes."),
    contaFinanceira: fields("Financial account.", { id }),
    categoria: fields("Category.", { id }),
    origem: fields("Source record.", {
      id,
    }),
    contato: fields("Contact.", { id }),
  },
  ["data", "valor", "debCred", "competencia", "observacoes"],
);
export const contractBody: { properties: Record<string, JsonSchema> } = fields(
  "Recurring contract and billing settings.",
  {
    descricao: s.string("Contract description."),
    data: date,
    numero: s.string("Contract number."),
    valor: s.number("Contract amount."),
    situacao: enumeration("0 inactive, 1 active, 2 settled, 3 exempt, 4 under evaluation.", [0, 1, 2, 3, 4]),
    contato: ref,
    dataFim: s.string("Contract end month in YYYY-MM format."),
    tipoManutencao: enumeration("1 fixed amount, 2 indexed.", [1, 2]),
    emitirOrdemServico: s.boolean("Issue a service order."),
    observacoes: s.string("Notes."),
    vendedor: fields(
      "Salesperson commission.",
      {
        id,
        comissao: fields(
          "Commission terms.",
          {
            aliquota: s.number("Commission rate."),
            numeroParcelas: s.integer("Commission installment count."),
          },
          ["aliquota", "numeroParcelas"],
        ),
      },
      ["id", "comissao"],
    ),
    categoria: ref,
    desconto: fields(
      "Contract discount.",
      {
        valor: s.number("Discount amount."),
        dataFim: s.string("Discount end month in YYYY-MM format."),
      },
      ["valor", "dataFim"],
    ),
    contaContabil: ref,
    formaPagamento: ref,
    notaFiscal: fields("Recurring invoice settings.", {
      mes: enumeration("1 no reference month, 2 current month, 3 previous month.", [1, 2, 3]),
      gerar: enumeration("1 do not generate, 2 generate on billing.", [1, 2]),
      descontarImpostoRenda: enumeration("1 withhold income tax, 2 do not withhold, 3 use NFS-e defaults.", [1, 2, 3]),
      texto: s.string("Invoice text."),
      cfop: s.string("CFOP code."),
      iss: fields("ISS settings.", {
        descontar: s.boolean("Withhold ISS."),
        aliquota: s.number("ISS percentage; zero uses the default."),
      }),
      item: fields("Invoice item.", { codigoServico: s.string("Service code."), produto: ref }),
    }),
    cobranca: fields("Billing schedule.", {
      dataBase: date,
      contato: ref,
      vencimento: fields("Due date rules.", {
        tipo: enumeration("1 current month, 2 next month, 3 two months later.", [1, 2, 3]),
        dia: s.integer("Day of month; Bling uses the last valid day when necessary."),
        periodicidade: enumeration(
          "1 monthly, 2 bimonthly, 3 quarterly, 4 semiannual, 5 annual, 6 biennial, 7 triennial.",
          [1, 2, 3, 4, 5, 6, 7],
        ),
      }),
    }),
  },
  [
    "descricao",
    "data",
    "numero",
    "valor",
    "situacao",
    "contato",
    "dataFim",
    "tipoManutencao",
    "emitirOrdemServico",
    "observacoes",
    "vendedor",
    "categoria",
    "desconto",
    "contaContabil",
    "formaPagamento",
    "cobranca",
  ],
);
