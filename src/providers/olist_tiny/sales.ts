import type { Route } from "./contract.ts";

import { s } from "../../core/json-schema.ts";
import {
  created,
  dates,
  fields,
  id,
  items,
  link,
  list,
  markerFilter,
  name,
  orderId,
  page,
  productId,
  record,
  ref,
  route,
  sellerId,
  sort,
  taxId,
} from "./contract.ts";

const order = "/pedidos/{idPedido}";
const invoice = "/notas/{idNota}";
const quote = "/orcamentos/{idOrcamento}";
const purchase = "/ordem-compra/{idOrdemCompra}";
const shipment = "/expedicao/{idAgrupamento}";
const status = {
  ...s.integer(
    "0 open, 1 invoiced, 2 cancelled, 3 approved, 4 preparing, 5 shipped, 6 delivered, 7 ready, 8 incomplete, 9 undelivered, 10 returning.",
  ),
  enum: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
};
const picking = { ...s.integer("1 waiting, 2 picked, 3 packed, 4 picking."), enum: [1, 2, 3, 4] };
const purchaseStatus = {
  ...s.integer("0 open, 1 fulfilled, 2 cancelled, 3 in progress."),
  enum: [0, 1, 2, 3],
};
const quoteStatus = s.stringEnum("Quote status.", [
  "Aguardando",
  "Aprovado",
  "Concluído",
  "Em aberto",
  "Modelo",
  "Não aprovado",
  "Pendente",
  "Rascunho",
]);
const number = s.integer("Document number.");
const invoiceId = s.integer("Invoice ID.");
const shippingId = s.integer("Shipping method ID.");
const storeNumber = s.string("Online store order number.");
const date = s.nullableString("Date (YYYY-MM-DD).");
const expected = s.nullableString("Expected date.");
const notes = s.nullableString("Notes.");
const internal = s.nullableString("Internal notes.");
const quantity = s.nullableNumber("Quantity.");
const amount = s.nullableNumber("Amount.");
const unit = s.nullableNumber("Unit price.");
const lines = s.array(
  "Order lines.",
  fields({
    produto: s.object(
      "Product reference.",
      { id, tipo: s.nullable(s.stringEnum("Product or service.", ["P", "S"])) },
      { required: ["id"] },
    ),
    quantidade: quantity,
    valorUnitario: unit,
    infoAdicional: notes,
  }),
);
const contact = fields({ id: s.nullableInteger("Contact ID.") });
const seller = ref("Salesperson.");
const operation = fields({ id: s.nullableInteger("Fiscal operation ID.") });
const warehouse = ref("Warehouse.");
const prices = fields({ id: s.nullableInteger("Price list ID.") });
const shipping = {
  codigoRastreamento: s.nullableString("Tracking code."),
  urlRastreamento: s.nullableString("Tracking URL."),
  formaEnvio: ref("Shipping method."),
  formaFrete: ref("Freight method."),
};
const tracking = {
  ...shipping,
  fretePagoEmpresa: s.nullableNumber("Freight paid by company."),
  idContatoTransportadora: s.nullableInteger("Carrier contact ID."),
  volumes: s.nullableInteger("Package count."),
  pesoBruto: s.nullableNumber("Gross weight."),
  pesoLiquido: s.nullableNumber("Net weight."),
};
const installments = s.nullable(
  s.array(
    "Installments.",
    s.looseObject("Installment.", {
      dias: s.nullableInteger("Days."),
      data: date,
      valor: amount,
      observacoes: notes,
    }),
  ),
);
const payment = { parcelas: installments, categoria: record };
const common = {
  dataPrevista: expected,
  dataEnvio: s.nullableString("Shipping time (YYYY-MM-DD HH:mm:ss)."),
  observacoes: notes,
  observacoesInternas: internal,
  pagamentosIntegrados: s.array("Integrated payments.", record),
  naturezaOperacao: operation,
};
const newOrder = fields({
  ...common,
  situacao: s.nullable(status),
  data: date,
  dataEntrega: s.nullableString("Delivery date."),
  numeroOrdemCompra: s.nullableString("Purchase order number."),
  valorDesconto: s.nullableNumber("Discount."),
  valorFrete: s.nullableNumber("Freight."),
  valorOutrasDespesas: s.nullableNumber("Other expenses."),
  idContato: s.nullableInteger("Contact ID."),
  listaPreco: prices,
  vendedor: seller,
  enderecoEntrega: s.looseObject("Delivery address."),
  consumidorFinal: s.looseObject("End customer."),
  ecommerce: fields({
    id: s.nullableInteger("Store ID."),
    numeroPedidoEcommerce: s.nullable(storeNumber),
  }),
  transportador: s.looseObject("Carrier.", shipping),
  intermediador: s.looseObject("Intermediary."),
  deposito: warehouse,
  pagamento: fields({ ...payment, formaRecebimento: record, meioPagamento: record }),
  itens: lines,
});
const orderFields = {
  id: s.nullableInteger("Sales order ID."),
  numeroPedido: s.nullableInteger("Sales order number."),
  situacao: s.nullable(status),
  cliente: s.looseObject("Customer."),
};
const createdOrder = s.looseObject("Created order.", {
  id,
  numeroPedido: s.string("Sales order number."),
});
const urls = s.array("Label URLs.", s.string("Label URL."));
const group = fields({
  idsPedidos: s.array("Sales orders.", orderId),
  idsNotasFiscais: s.array("Invoices.", invoiceId),
  idsExpedicoes: s.array("Shipments.", s.integer("Shipment ID.")),
  objetosAvulsos: s.array("Individual packages.", record),
});
const quoteBody = fields({
  contato: contact,
  data: date,
  observacao: notes,
  introducao: s.nullableString("Introduction."),
  assinatura: record,
  dataProximoContato: s.nullableString("Next contact date."),
  listaPreco: prices,
  naturezaOperacao: record,
  vendedor: seller,
  enderecoAlternativo: record,
  transportador: record,
  condicoesComerciais: record,
  condicoesGerais: record,
  itens: s.array(
    "Quote lines.",
    fields({
      produto: record,
      quantidade: s.number("Quantity."),
      valorUnitario: s.string("Unit price."),
      descrComplementarOrc: notes,
      prazoDisponibilidade: s.nullableInteger("Availability lead time."),
    }),
  ),
  extras: record,
  anexo: fields({ url: s.nullableString("Attachment URL.") }),
});
const purchaseData = {
  data: date,
  dataPrevista: expected,
  desconto: s.nullableNumber("Discount."),
  condicao: s.nullableString("Terms."),
  observacoes: notes,
  observacoesInternas: internal,
  fretePorConta: s.nullable(s.stringEnum("Freight payer.", ["R", "D", "T", "3", "4", "S"])),
  transportador: s.nullableString("Carrier."),
  parcelas: s.array("Installments.", record),
};
export const sales: Route[] = [
  route("list_orders", "Find sales orders by customer, number, dates, markers or status.", "GET", "/pedidos", {
    query: {
      numero: number,
      nomeCliente: name,
      codigoCliente: s.string("Customer code."),
      cpfCnpj: taxId,
      ...dates,
      dataAtualizacao: s.string("Last update."),
      situacao: status,
      numeroPedidoEcommerce: storeNumber,
      idVendedor: sellerId,
      marcadores: markerFilter,
      origemPedido: { ...s.integer("0 sales order, 1 point of sale."), enum: [0, 1] },
      ...sort,
    },
    output: list(s.looseObject("Sales order.", orderFields)),
  }),
  route("get_order", "Get a sales order with lines, totals and shipping details.", "GET", order, {
    output: s.looseObject("Sales order.", {
      ...orderFields,
      valorTotalPedido: amount,
      itens: s.nullable(
        s.array(
          "Order lines.",
          s.looseObject("Order line.", {
            produto: record,
            quantidade: quantity,
            valorUnitario: unit,
          }),
        ),
      ),
    }),
  }),
  route("create_order", "Create a sales order, optionally with payment and shipping details.", "POST", "/pedidos", {
    body: newOrder,
    output: createdOrder,
  }),
  route("update_order", "Update sales order dates, notes, payments or fiscal operation.", "PUT", order, {
    body: fields({ ...common, pagamento: fields(payment) }),
  }),
  route(
    "replace_order_items",
    "Replace all order lines. An empty list removes all lines. Olist recalculates totals, taxes and installments.",
    "PUT",
    order + "/itens",
    { body: s.requiredObject("Request body.", { itens: lines }) },
  ),
  route("update_order_status", "Change sales order status, including cancellation.", "PUT", order + "/situacao", {
    body: s.requiredObject("Request body.", { situacao: status }),
    operation: "destructive",
  }),
  route("update_order_tracking", "Update order tracking and shipment details.", "PUT", order + "/despacho", {
    body: fields({ ...tracking, dataPrevista: expected, observacoes: notes }),
  }),
  route("post_order_stock", "Post inventory movements for a sales order.", "POST", order + "/lancar-estoque"),
  route("reverse_order_stock", "Reverse inventory postings for a sales order.", "POST", order + "/estornar-estoque", {
    operation: "destructive",
  }),
  route("post_order_accounts", "Post financial entries for a sales order.", "POST", order + "/lancar-contas"),
  route("reverse_order_accounts", "Reverse financial postings for a sales order.", "POST", order + "/estornar-contas", {
    operation: "destructive",
  }),
  route("generate_order_invoice", "Generate an invoice from an order.", "POST", order + "/gerar-nota-fiscal", {
    body: fields({ modelo: { ...s.integer("55 NF-e or 65 NFC-e."), enum: [55, 65] } }),
    output: created,
  }),
  route(
    "generate_production_order",
    "Generate production orders from a sales order.",
    "POST",
    order + "/gerar-ordem-producao",
    {
      body: fields({
        itens: s.array("Production lines.", fields({ idProduto: s.nullable(productId), quantidade: quantity })),
        lancarEstoque: s.boolean("Post stock."),
        gerarOrdensRelacionadas: s.boolean("Generate related orders."),
      }),
      output: s.looseObject("Production orders.", { itens: s.array("Records.", record) }),
    },
  ),
  route(
    "list_production_orders",
    "Find production orders by product, sales order, dates or status.",
    "GET",
    "/ordem-producao",
    {
      query: {
        situacao: { ...s.integer("Production status."), enum: [0, 1, 2, 3] },
        numero: number,
        idPedido: orderId,
        idProduto: productId,
        ...dates,
        dataInicialPrevista: s.string("Expected start date."),
        dataFinalPrevista: s.string("Expected end date."),
        ...sort,
      },
      output: list(),
    },
  ),
  route("get_production_order", "Get a production order.", "GET", "/ordem-producao/{idOrdemProducao}", {
    output: s.looseObject("Production order.", {
      id: s.nullable(id),
      numero: s.nullable(number),
      produto: record,
      quantidade: quantity,
    }),
  }),
  route("list_picking_tasks", "List warehouse picking tasks.", "GET", "/separacao", {
    query: { situacao: picking, idFormaEnvio: shippingId, ...dates, ...sort },
    output: list(),
  }),
  route("get_picking_task", "Get a picking task.", "GET", "/separacao/{idSeparacao}", {
    output: s.looseObject("Picking task.", {
      id: s.nullable(id),
      situacao: s.nullable(picking),
      itens: s.nullable(s.array("Records.", record)),
    }),
  }),
  route("update_picking_status", "Change picking or packing status.", "PUT", "/separacao/{idSeparacao}/situacao", {
    body: s.requiredObject("Request body.", { situacao: picking }),
  }),
  route("list_shipment_groups", "List shipment groups by order, invoice, method or date.", "GET", "/expedicao", {
    query: { idFormaEnvio: shippingId, ...dates, idPedido: orderId, idNota: invoiceId, ...sort },
    output: list(),
  }),
  route("get_shipment_group", "Get a shipment group.", "GET", shipment, {
    output: s.looseObject("Shipment group.", { id, expedicoes: s.array("Shipments.", record) }),
  }),
  route("create_shipment_group", "Group orders, invoices, shipments or packages for dispatch.", "POST", "/expedicao", {
    body: group,
    output: created,
  }),
  route("add_shipment_sources", "Add sources to a shipment group.", "POST", shipment + "/origens", {
    body: group,
  }),
  route("update_shipment", "Update package and logistics information.", "PUT", shipment + "/expedicao/{idExpedicao}", {
    body: fields({
      descricao: s.nullableString("Description."),
      volume: record,
      logistica: record,
    }),
  }),
  route("complete_dispatch", "Complete dispatch for a shipment group.", "POST", shipment + "/concluir"),
  route("get_group_labels", "Get shipping label URLs for a group.", "GET", shipment + "/etiquetas", {
    output: s.looseObject("Shipping labels.", { urls }),
  }),
  route(
    "get_shipment_labels",
    "Get shipping label URLs for a shipment.",
    "GET",
    shipment + "/expedicao/{idExpedicao}/etiquetas",
    { output: s.looseObject("Shipping labels.", { urls }) },
  ),
  route(
    "dispatch_orders",
    "Complete dispatch for up to ten orders and get label URLs. This may buy postage. Inspect each result for errors.",
    "POST",
    "/expedicao/etiquetas",
    {
      body: s.requiredObject("Request body.", {
        idsPedidos: s.array("Sales orders.", orderId, { minItems: 1, maxItems: 10 }),
      }),
      output: s.looseObject("Dispatch results.", {
        itens: s.array(
          "Records.",
          s.looseObject("Dispatch result.", { idPedido: orderId, urls, erro: s.nullable(record) }),
        ),
      }),
    },
  ),
  route("list_invoices", "Find fiscal invoices by order, customer, date or status.", "GET", "/notas", {
    query: {
      tipo: s.stringEnum("Incoming or outgoing.", ["E", "S"]),
      numero: number,
      cpfCnpj: taxId,
      ...dates,
      situacao: { ...s.integer("Invoice status."), minimum: 1, maximum: 10 },
      numeroPedidoEcommerce: storeNumber,
      idVendedor: sellerId,
      idFormaEnvio: shippingId,
      idVenda: s.integer("Sale ID."),
      marcadores: markerFilter,
      ...sort,
    },
    output: list(),
  }),
  route("get_invoice", "Get fiscal invoice details.", "GET", invoice, {
    output: s.looseObject("Invoice.", {
      id,
      numero: s.nullableString("Document number."),
      chaveAcesso: s.nullableString("Access key."),
      valor: amount,
    }),
  }),
  route("get_invoice_item", "Get an invoice line by ID.", "GET", invoice + "/itens/{idItem}", {
    output: s.looseObject("Invoice line.", {
      id,
      idProduto: s.nullable(productId),
      quantidade: quantity,
      valorUnitario: unit,
      valorTotal: amount,
    }),
  }),
  route("get_invoice_link", "Get a fiscal invoice link.", "GET", invoice + "/link", {
    output: link,
  }),
  route("update_invoice_tracking", "Update invoice tracking and shipping details.", "PUT", invoice + "/despacho", {
    body: fields(tracking),
  }),
  route("list_service_invoices", "Find service invoices by customer, dates or number.", "GET", "/notas-servico", {
    query: {
      serie: s.string("Series."),
      numero: number,
      numeroNfse: s.string("NFS-e number."),
      cliente: name,
      cpfCnpj: taxId,
      ...dates,
      situacao: { ...s.integer("Invoice status."), enum: [1, 2, 3, 4, 7] },
      idVendedor: sellerId,
      ...sort,
    },
    output: list(),
  }),
  route("get_service_invoice", "Get service invoice details.", "GET", "/notas-servico/{idNotaServico}", {
    output: s.looseObject("Invoice.", {
      id: s.nullable(id),
      numeroNfse: s.nullableString("NFS-e number."),
      valor: amount,
      link: s.nullableString("Document URL."),
    }),
  }),
  route("get_service_invoice_link", "Get a service invoice link.", "GET", "/notas-servico/{idNotaServico}/link", {
    output: link,
  }),
  route("list_quotes", "Search sales quotes.", "GET", "/orcamentos", {
    query: {
      situacao: quoteStatus,
      dataInicio: dates.dataInicial,
      dataFim: dates.dataFinal,
      consulta: s.string("Search text."),
      idVendedor: sellerId,
      ...page,
    },
    output: list(),
  }),
  route("get_quote", "Get a sales quote.", "GET", quote, {
    output: s.looseObject("Quote.", {
      id: s.nullable(id),
      numeroProposta: s.nullableString("Document number."),
      itens: s.array("Quote lines.", record),
      valorTotal: amount,
    }),
  }),
  route("list_quote_templates", "List quote templates.", "GET", "/orcamentos/modelos", {
    output: items(),
  }),
  route("create_quote", "Create a sales quote.", "POST", "/orcamentos", {
    body: quoteBody,
    output: created,
  }),
  route("update_quote", "Update a sales quote.", "PUT", quote, { body: quoteBody }),
  route("update_quote_status", "Change the status of a quote.", "PUT", quote + "/situacao", {
    body: s.requiredObject("Request body.", { situacao: quoteStatus }),
  }),
  route("delete_quote", "Delete a sales quote.", "DELETE", quote),
  route("convert_quote_to_order", "Create a sales order from a quote.", "POST", quote + "/venda", {
    output: createdOrder,
  }),
  route("list_purchase_orders", "Find purchase orders by supplier, date, number or status.", "GET", "/ordem-compra", {
    query: {
      numero: number,
      ...dates,
      marcadores: markerFilter,
      nomeFornecedor: name,
      codigoFornecedor: s.string("Supplier code."),
      situacao: purchaseStatus,
      ...sort,
    },
    output: list(),
  }),
  route("get_purchase_order", "Get a purchase order.", "GET", purchase, {
    output: s.looseObject("Purchase order.", {
      id,
      numeroPedido: s.nullableString("Purchase order number."),
      situacao: s.nullable(purchaseStatus),
      itens: s.array("Purchase lines.", record),
      totalPedidoCompra: amount,
    }),
  }),
  route("create_purchase_order", "Create a purchase order for a supplier.", "POST", "/ordem-compra", {
    body: fields(
      {
        ...purchaseData,
        contato: contact,
        categoria: record,
        frete: s.nullableNumber("Freight."),
        itens: s.array(
          "Purchase lines.",
          fields({
            produto: record,
            quantidade: quantity,
            valor: amount,
            informacoesAdicionais: notes,
            aliquotaIPI: s.nullableNumber("IPI rate."),
            valorICMS: s.nullableNumber("ICMS amount."),
          }),
        ),
      },
      ["contato"],
    ),
    output: createdOrder,
  }),
  route("update_purchase_order", "Update purchase order terms, dates and shipping.", "PUT", purchase, {
    body: fields(purchaseData),
  }),
  route(
    "update_purchase_status",
    "Change purchase order status, including cancellation.",
    "PUT",
    purchase + "/situacao",
    { body: s.requiredObject("Request body.", { situacao: purchaseStatus }), operation: "destructive" },
  ),
  route("post_purchase_accounts", "Post financial entries for a purchase order.", "POST", purchase + "/lancar-contas"),
  route("post_purchase_stock", "Post purchase inventory to a warehouse.", "POST", purchase + "/lancar-estoque", {
    body: s.requiredObject("Request body.", { deposito: warehouse }),
  }),
];
