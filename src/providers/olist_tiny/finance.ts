import type { Route } from "./contract.ts";

import { s } from "../../core/json-schema.ts";
import {
  contactId,
  created,
  dates,
  description,
  fields,
  id,
  items,
  labels,
  list,
  markerFilter,
  name,
  page,
  record,
  ref,
  route,
  sort,
  taxId,
} from "./contract.ts";
const cash = "/caixa/{idLancamento}";
const payable = "/contas-pagar/{idContaPagar}";
const receivable = "/contas-receber/{idContaReceber}";
const account = s.integer("Financial account ID.");
const bank = s.stringEnum("Bank code.", [
  "001",
  "033",
  "041",
  "104",
  "104_SIGCB",
  "237",
  "341",
  "399",
  "748",
  "756",
  "004",
  "422",
  "136",
  "091",
  "197",
  "077",
  "509",
  "509_GUEST",
  "OUTRO",
]);
const active = s.stringEnum("Active or inactive.", ["A", "I"]);
const category = fields({ id: s.nullableInteger("Category ID.") });
const contact = fields({ id: s.nullableInteger("Contact ID.") });
const memo = s.string("Memo.");
const amount = s.number("Amount.");
const type = s.stringEnum("D outflow, C inflow, S balance.", ["D", "C", "S"]);
const date = s.string("Date (YYYY-MM-DD).");
const period = s.nullableString("Accounting month (YYYY-MM).");
const cashBody = fields(
  {
    historico: memo,
    data: date,
    dataCompetencia: period,
    valor: amount,
    tipo: type,
    categoria: category,
    conta: ref("Account."),
    contato: contact,
    anexos: s.nullable(
      s.array("Attachments.", fields({ url: s.nullableString("Attachment URL.") }), {
        maxItems: 10,
      }),
    ),
    marcadores: s.nullable(labels),
  },
  ["data", "historico", "valor", "tipo"],
);
const filters = {
  nomeCliente: name,
  cpfCnpj: taxId,
  situacao: s.stringEnum("Payment status.", [
    "aberto",
    "cancelada",
    "pago",
    "parcial",
    "prevista",
    "atrasadas",
    "emissao",
  ]),
  dataInicialEmissao: s.string("Issue date from."),
  dataFinalEmissao: s.string("Issue date through."),
  dataInicialVencimento: s.string("Due date from."),
  dataFinalVencimento: s.string("Due date through."),
  numeroDocumento: s.string("Document number."),
  marcadores: markerFilter,
  ...sort,
};
const due = s.string("Due date (YYYY-MM-DD).");
const entry = {
  data: s.nullable(date),
  dataVencimento: due,
  valor: amount,
  numeroDocumento: s.nullableString("Document number."),
  contato: contact,
  historico: s.nullable(memo),
  categoria: category,
  dataCompetencia: period,
  ocorrencia: s.nullable(
    s.stringEnum("Once, weekly, fortnightly, monthly, quarterly, semiannual, annual or installments.", [
      "U",
      "W",
      "Q",
      "M",
      "T",
      "S",
      "A",
      "P",
    ]),
  ),
  diaVencimento: s.nullableInteger("Due day."),
  quantidadeParcelas: s.nullableInteger("Installment count."),
  diaSemanaVencimento: s.nullableInteger("Due weekday."),
};
const required = ["dataVencimento", "valor", "contato"];
const update = {
  dataVencimento: due,
  categoria: category,
  dataCompetencia: period,
  atualizarContaRecorrente: s.boolean("Apply to recurring entry."),
};
const settlement = {
  data: s.nullableString("Payment date (DD/MM/YYYY)."),
  categoria: category,
  historico: s.nullable(memo),
  valorPago: s.number("Amount paid.", { minimum: 0 }),
};
const reverse = {
  body: fields({ estornarContasRelacionadas: s.boolean("Reverse related entries.") }),
  optionalBody: true,
  operation: "destructive" as const,
  output: s.looseObject("Reversal result.", {
    mensagem: s.string("Message."),
    contas: s.array("Accounts.", record),
    success: s.boolean("Request succeeded."),
  }),
};
const bill = s.looseObject("Financial entry.", {
  id: s.nullableInteger("Record ID."),
  situacao: s.nullable(filters.situacao),
  valor: s.nullable(amount),
  saldo: s.nullableNumber("Balance."),
  dataVencimento: s.nullable(due),
});
const methodStatus = { ...s.integer("Method status."), enum: [1, 2] };
const method = s.looseObject("Method details.", {
  id,
  nome: s.nullable(name),
  situacao: s.nullable(methodStatus),
});
export const finance: Route[] = [
  route("list_cash_entries", "Find cash entries by account, category, dates or type.", "GET", "/caixa", {
    query: {
      nomeCliente: name,
      historico: memo,
      ...dates,
      idContaFinanceira: account,
      idCategoria: s.integer("Category ID."),
      tipo: type,
      ...sort,
    },
    output: list(),
  }),
  route("get_cash_entry", "Get a cash entry.", "GET", cash, {
    output: s.looseObject("Financial entry.", {
      id,
      historico: memo,
      data: date,
      valor: amount,
      tipo: s.nullable(type),
    }),
  }),
  route("create_cash_entry", "Record a cash inflow, outflow or balance.", "POST", "/caixa", {
    body: cashBody,
    output: created,
  }),
  route("update_cash_entry", "Edit a cash entry.", "PUT", cash, { body: cashBody }),
  route("delete_cash_entry", "Delete a cash entry.", "DELETE", cash),
  route("list_cash_balances", "List cash balances by account and date.", "GET", "/caixa/saldos", {
    query: {
      idContaFinanceira: account,
      ...dates,
      descricao: description,
      situacao: active,
      ...sort,
    },
    output: list(),
  }),
  route("list_finance_categories", "List income and expense categories.", "GET", "/categorias-receita-despesa", {
    query: { descricao: description, grupo: s.string("Group."), ...sort },
    output: list(),
  }),
  route("list_financial_accounts", "Find financial accounts.", "GET", "/contas-financeiras", {
    query: { descricao: description, situacao: active, ...sort },
    output: list(),
  }),
  route("list_bank_accounts", "Find bank accounts.", "GET", "/contas-bancarias", {
    query: { descricao: description, banco: bank, ...sort },
    output: list(),
  }),
  route("list_bank_statements", "Find bank statements by file, account or date.", "GET", "/extratos-bancarios", {
    query: { arquivo: s.string("File name."), ...dates, idContaFinanceira: account, ...sort },
    output: list(),
  }),
  route("get_bank_statement", "Get a bank statement.", "GET", "/extratos-bancarios/{idExtratoBancario}", {
    output: s.looseObject("Bank statement.", {
      id,
      arquivo: s.string("File name."),
      movimentacoes: s.array("Records.", record),
    }),
  }),
  route("list_payables", "Find accounts payable by contact, dates or payment status.", "GET", "/contas-pagar", {
    query: { ...filters, idContato: contactId },
    output: list(bill),
  }),
  route("get_payable", "Get an account payable.", "GET", payable, { output: bill }),
  route("create_payable", "Create an account payable.", "POST", "/contas-pagar", {
    body: fields(
      {
        ...entry,
        formaPagamento: s.nullable({
          ...s.integer("Payment method code."),
          enum: [0, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22],
        }),
      },
      required,
    ),
    output: created,
  }),
  route("update_payable", "Update a payable or recurring payable.", "PUT", payable, {
    body: fields({ ...update, valor: s.nullable(amount) }, ["dataVencimento"]),
  }),
  route("settle_payable", "Record payment of a payable.", "POST", payable + "/baixar", {
    optionalBody: true,
    body: fields({
      ...settlement,
      contaOrigem: ref("Source account."),
      taxa: s.number("Fee.", { minimum: 0 }),
      juros: s.number("Interest.", { minimum: 0 }),
      desconto: s.number("Discount.", { minimum: 0 }),
      acrescimo: s.number("Surcharge.", { minimum: 0 }),
    }),
  }),
  route("reverse_payable", "Reverse a payable settlement.", "POST", payable + "/estornar", reverse),
  route("list_payable_payments", "List payments for a payable.", "GET", payable + "/recebimentos", {
    output: items(),
  }),
  route(
    "list_receivables",
    "Find receivables by customer, dates, invoice or payment status.",
    "GET",
    "/contas-receber",
    {
      query: {
        ...filters,
        numeroBanco: s.string("Bank number."),
        idNota: s.integer("Invoice ID."),
        idVenda: s.integer("Sale ID."),
        dataAtualizacao: s.string("Last update."),
      },
      output: list(bill),
    },
  ),
  route("get_receivable", "Get an account receivable.", "GET", receivable, { output: bill }),
  route("create_receivable", "Create an account receivable.", "POST", "/contas-receber", {
    body: fields({ ...entry, formaRecebimento: s.nullableInteger("Receipt method ID.") }, required),
    output: created,
  }),
  route("update_receivable", "Update a receivable or recurring receivable.", "PUT", receivable, {
    body: fields({ ...update, taxa: s.nullableNumber("Fee.") }, ["dataVencimento"]),
  }),
  route("settle_receivable", "Record receipt of a receivable.", "POST", receivable + "/baixar", {
    optionalBody: true,
    body: fields({
      ...settlement,
      contaDestino: ref("Destination account."),
      taxa: s.string("Fee."),
      juros: s.string("Interest."),
      desconto: s.string("Discount."),
      acrescimo: s.string("Surcharge."),
    }),
  }),
  route("reverse_receivable", "Reverse a receivable settlement.", "POST", receivable + "/estornar", reverse),
  route("list_receivable_payments", "List payments for a receivable.", "GET", receivable + "/recebimentos", {
    output: items(),
  }),
  route("list_payment_methods", "List payment methods.", "GET", "/formas-pagamento", {
    query: { nome: name, situacao: methodStatus, ...page },
    output: list(),
  }),
  route("get_payment_method", "Get a payment method.", "GET", "/formas-pagamento/{idFormaPagamento}", {
    output: method,
  }),
  route("list_receipt_methods", "List receipt methods.", "GET", "/formas-recebimento", {
    query: { nome: name, situacao: methodStatus, ...page },
    output: list(),
  }),
  route("get_receipt_method", "Get a receipt method.", "GET", "/formas-recebimento/{idFormaRecebimento}", {
    output: method,
  }),
  route("list_receipt_channels", "List banks and gateways for receipts.", "GET", "/meios-recebimento", {
    query: {
      tipo: s.stringEnum("Channel type.", ["banco", "gateway"]),
      banco: bank,
      gateway: {
        ...s.integer("Gateway code."),
        enum: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 99],
      },
      situacao: methodStatus,
    },
    output: s.looseObject("Receipt channels.", { itens: s.array("Records.", record) }),
  }),
  route("list_shipping_methods", "List shipping methods.", "GET", "/formas-envio", {
    query: {
      nome: name,
      tipo: s.integer("Shipping method type.", { minimum: 0, maximum: 36 }),
      situacao: s.integer("Shipping method status.", { minimum: 0, maximum: 36 }),
      ...page,
    },
    output: list(),
  }),
  route("get_shipping_method", "Get a shipping method.", "GET", "/formas-envio/{idFormaEnvio}", {
    output: method,
  }),
  route("list_intermediaries", "Find intermediaries by name or CNPJ.", "GET", "/intermediadores", {
    query: { nome: name, cnpj: s.string("CNPJ."), ...page },
    output: list(),
  }),
  route("get_intermediary", "Get an intermediary.", "GET", "/intermediadores/{idIntermediador}", {
    output: s.looseObject("Intermediary.", {
      id: s.nullable(id),
      nome: s.nullable(name),
      cnpj: s.nullableString("CNPJ."),
    }),
  }),
];
