import type { BlingOperation } from "./operations.ts";

import { s } from "../../core/json-schema.ts";
import { invoiceBody, serviceInvoiceBody, serviceInvoiceSettings } from "./invoice-schemas.ts";
import { createdOutput, date, datetime, enumeration, fields, id, ids, listOutput, page, ref } from "./operations.ts";
import { storeRef } from "./order-schemas.ts";
export const invoiceOperations: BlingOperation[] = [];
for (const [family, base, key, label] of [
  ["invoice", "/nfe", "idNotaFiscal", "NF-e"],
  ["consumer_invoice", "/nfce", "idNotaFiscalConsumidor", "NFC-e"],
] as const) {
  const resource = `${base}/{${key}}`;
  invoiceOperations.push(
    {
      name: `list_${family}s`,
      description: `Search ${label} invoices by dates, access key, number, carrier, or status.`,
      method: "GET",
      path: base,
      operationType: "read",
      output: listOutput,
      query: {
        ...page,
        idTransportador: id,
        chaveAcesso: s.string("44-digit invoice access key; kept as text to preserve precision.", {
          minLength: 44,
          maxLength: 44,
        }),
        numero: s.integer("Invoice number."),
        serie: s.integer("Invoice series."),
        situacao: enumeration(
          "Fiscal invoice status.",
          family === "invoice" ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        ),
        dataEmissaoInicial: datetime,
        dataEmissaoFinal: datetime,
        ...(family === "invoice"
          ? {
              numeroLoja: s.string("Store order number."),
              tipo: s.stringEnum("0 incoming, 1 outgoing.", ["0", "1"]),
            }
          : {}),
      },
    },
    {
      name: `get_${family}`,
      description: `Get an ${label} invoice, including items, status, and available document links.`,
      method: "GET",
      path: resource,
      operationType: "read",
    },
    {
      name: `create_${family}`,
      description: `Create an ${label} invoice draft. Use send_${family} to submit it for issuance.`,
      method: "POST",
      path: base,
      operationType: "write",
      body: invoiceBody,
      output: createdOutput,
    },
    {
      name: `update_${family}`,
      description: `Save an ${label} invoice draft.`,
      method: "PUT",
      path: resource,
      operationType: "write",
      body: invoiceBody,
    },
    {
      name: `send_${family}`,
      description: `Submit an ${label} invoice for issuance. Use get_${family} to inspect the resulting fiscal status.`,
      method: "POST",
      path: `${resource}/enviar`,
      operationType: "write",
      query: family === "invoice" ? { enviarEmail: s.boolean("Email the invoice.") } : undefined,
    },
    {
      name: `post_${family}_accounts`,
      description: `Create financial postings for an ${label} invoice.`,
      method: "POST",
      path: `${resource}/lancar-contas`,
      operationType: "write",
    },
    {
      name: `reverse_${family}_accounts`,
      description: `Reverse financial postings for an ${label} invoice.`,
      method: "POST",
      path: `${resource}/estornar-contas`,
      operationType: "destructive",
    },
    {
      name: `post_${family}_stock`,
      description: `Post an ${label} invoice to stock using the configured warehouse.`,
      method: "POST",
      path: `${resource}/lancar-estoque`,
      operationType: "write",
    },
    {
      name: `post_${family}_warehouse_stock`,
      description: `Post an ${label} invoice to stock in a selected warehouse.`,
      method: "POST",
      path: `${resource}/lancar-estoque/{idDeposito}`,
      operationType: "write",
    },
    {
      name: `reverse_${family}_stock`,
      description: `Reverse stock postings for an ${label} invoice.`,
      method: "POST",
      path: `${resource}/estornar-estoque`,
      operationType: "destructive",
    },
  );
}
invoiceOperations.push(
  {
    name: "delete_invoices",
    description: "Delete selected NF-e invoices. The result includes deleted IDs and any upstream warnings.",
    method: "DELETE",
    path: "/nfe",
    operationType: "destructive",
    query: { idsNotas: ids },
    requiredQuery: ["idsNotas"],
    output: s.looseObject("Invoice deletion result.", {
      data: s.looseObject(
        "Deleted invoices and warnings.",
        {
          idsExcluidos: s.array("Deleted invoice IDs.", id),
          alertas: s.array("Warnings.", s.string("Warning.")),
        },
        { required: [] },
      ),
    }),
  },
  {
    name: "download_invoice",
    description:
      "Download NF-e PDF or XML documents to temporary URLs. Connector decodes and decompresses Bling's document response.",
    method: "GET",
    path: "/nfe/documento/{chaveAcesso}",
    operationType: "read",
    stringIds: ["chaveAcesso"],
    query: { formato: s.stringEnum("Document format.", ["pdf", "xml"]) },
    requiredQuery: ["formato"],
    output: s.requiredObject("Downloaded documents.", {
      files: s.array(
        "Downloaded files.",
        s.requiredObject("Downloaded document.", {
          fileId: s.string("Transit file identifier."),
          downloadUrl: s.string("Temporary download URL."),
          fileName: s.string("File name."),
          mimeType: s.string("File MIME type."),
        }),
      ),
    }),
  },
  {
    name: "list_service_invoices",
    description: "Search NFS-e service invoices by issue date or status.",
    method: "GET",
    path: "/nfse",
    operationType: "read",
    output: listOutput,
    query: {
      ...page,
      situacao: enumeration("Service invoice status filter.", [1, 2, 3, 4]),
      dataEmissaoInicial: date,
      dataEmissaoFinal: date,
    },
  },
  {
    name: "get_service_invoice",
    description: "Get an NFS-e service invoice and its fiscal status.",
    method: "GET",
    path: "/nfse/{idNotaServico}",
    operationType: "read",
  },
  {
    name: "create_service_invoice",
    description: "Create an NFS-e service invoice draft with services, installments, and caller-supplied tax settings.",
    method: "POST",
    path: "/nfse",
    operationType: "write",
    body: serviceInvoiceBody,
    output: createdOutput,
  },
  {
    name: "delete_service_invoice",
    description: "Delete a service invoice.",
    method: "DELETE",
    path: "/nfse/{idNotaServico}",
    operationType: "destructive",
  },
  {
    name: "send_service_invoice",
    description: "Submit a service invoice for issuance. Inspect get_service_invoice for its fiscal status.",
    method: "POST",
    path: "/nfse/{idNotaServico}/enviar",
    operationType: "write",
  },
  {
    name: "cancel_service_invoice",
    description: "Cancel a service invoice with a reason and justification.",
    method: "POST",
    path: "/nfse/{idNotaServico}/cancelar",
    operationType: "destructive",
    body: fields("Cancellation reason.", {
      codigoMotivo: enumeration("1 issuance error, 2 service not provided, 9 other.", [1, 2, 9]),
      justificativa: s.string("Cancellation justification."),
    }),
  },
  {
    name: "get_service_invoice_settings",
    description:
      "Get NFS-e issuance, numbering, tax, and email settings. Municipal portal credentials are omitted from the returned settings.",
    method: "GET",
    path: "/nfse/configuracoes",
    operationType: "read",
  },
  {
    name: "update_service_invoice_settings",
    description: "Update NFS-e issuance, numbering, tax, email, and municipal portal settings.",
    method: "PUT",
    path: "/nfse/configuracoes",
    operationType: "write",
    body: serviceInvoiceSettings,
  },
  {
    name: "list_operation_natures",
    description: "List fiscal operation natures before creating invoices or calculating taxes.",
    method: "GET",
    path: "/naturezas-operacoes",
    operationType: "read",
    output: listOutput,
    query: {
      ...page,
      situacao: enumeration("0 inactive, 1 active.", [0, 1]),
      descricao: s.string("Description."),
    },
  },
  {
    name: "calculate_operation_taxes",
    description:
      "Calculate taxes for a product under an existing fiscal operation nature using caller-supplied destination and tax regime.",
    method: "POST",
    path: "/naturezas-operacoes/{idNaturezaOperacao}/obter-tributacao",
    operationType: "read",
    body: fields(
      "Tax calculation inputs.",
      {
        tipoNota: enumeration("0 incoming, 1 outgoing.", [0, 1]),
        uf: s.string("Recipient state."),
        municipio: ref,
        obterRegras: s.boolean("Include tax rule values."),
        crt: enumeration("1 Simples Nacional, 2 excess revenue threshold, 3 regular regime, 4 MEI.", [1, 2, 3, 4]),
        loja: storeRef,
        produto: fields(
          "Product tax inputs.",
          {
            id,
            valorUnitario: s.number("Unit price."),
            cupomFiscal: s.integer("Fiscal receipt indicator."),
            origem: enumeration("Product origin code.", [0, 1, 2, 3, 4, 5, 6, 7, 8]),
            quantidade: s.number("Quantity."),
          },
          ["id", "valorUnitario", "cupomFiscal", "origem", "quantidade"],
        ),
      },
      ["tipoNota", "uf", "municipio", "loja", "produto"],
    ),
    output: s.looseObject("Calculated taxes.", { data: s.looseObject("Tax calculation result.") }),
  },
);
for (const [family] of [
  ["invoice", "idNotaFiscal"],
  ["consumer_invoice", "idNotaFiscalConsumidor"],
  ["service_invoice", "idNotaServico"],
] as const) {
  const submit = invoiceOperations.find((operation) => operation.name === `send_${family}`)!;
  submit.asyncLifecycle = { startActionId: `bling.send_${family}`, statusActionId: `bling.get_${family}` };
  submit.output = s.looseObject(
    "Submitted invoice and upstream response.",
    { invoiceId: id, data: s.unknown("Upstream submission result, when returned.") },
    { required: ["invoiceId"] },
  );
  const result = invoiceOperations.find((operation) => operation.name === `get_${family}`)!;
  result.asyncLifecycle = { startActionId: `bling.send_${family}`, statusActionId: `bling.get_${family}` };
  result.output = s.looseObject("Invoice and issuance state.", {
    state: s.stringEnum("Normalized issuance state; unknown preserves an undocumented upstream status.", [
      "processing",
      "issued",
      "failed",
      "unknown",
    ]),
    data: s.looseObject("Invoice details."),
  });
}
