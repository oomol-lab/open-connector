import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { idInput, successOutput } from "./schemas.ts";
const fileOutput = s.requiredObject("Downloaded file stored in temporary file transit.", {
  fileId: s.string("Transit file identifier."),
  downloadUrl: s.string("Temporary download URL."),
  fileName: s.string("File name."),
  mimeType: s.string("File MIME type."),
});
const captureOutput = s.looseObject(
  "Extracted capture details. Preview fields are available only while status is PENDENTE.",
  {
    id: s.string("Capture ID."),
    id_documento: s.string("Source document ID."),
    status: s.string("Capture status."),
    previa_evento_financeiro: s.looseObject("Proposed financial event."),
    sugestao_evento_financeiro: s.looseObject("Suggested match to an existing financial event."),
  },
  { required: [] },
);
export const documentActions: ActionDefinition[] = [
  defineProviderAction("conta_azul", {
    name: "download_sale_pdf",
    description: "Download a sale PDF to a temporary URL.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: idInput,
    outputSchema: fileOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "download_charge_pdf",
    description: "Download a boleto charge PDF to a temporary URL. Pix and payment-link charges have no PDF.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: idInput,
    outputSchema: fileOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "download_invoice",
    description: "Download an NF-e XML, or a ZIP containing the invoice and correction letters, to a temporary URL.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Invoice to download.", {
      chave: s.nonEmptyString("Invoice access key."),
    }),
    outputSchema: fileOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "submit_document_capture",
    description:
      "Download a PDF, JPEG, PNG, or BMP from a public URL and submit it for document extraction. The maximum size is 10 MB. Review extracted data before accepting a financial event.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Document to extract.",
      {
        fileUrl: s.string("Public download URL of the document.", { format: "uri" }),
        fileName: s.nonEmptyString("Document file name, including its extension."),
        descricao: s.string("Optional document description.", { maxLength: 255 }),
      },
      { optional: ["descricao"] },
    ),
    outputSchema: s.object(
      "Submitted document.",
      {
        documentId: s.string("Document ID used to check processing."),
        nome: s.string("Uploaded document name."),
      },
      { optional: ["nome"] },
    ),
    asyncLifecycle: {
      startActionId: "conta_azul.submit_document_capture",
      statusActionId: "conta_azul.get_document_capture_result",
    },
  }),
  defineProviderAction("conta_azul", {
    name: "get_document_capture_result",
    description:
      "Check document extraction and return its capture IDs. A completed document may have no captures. Fetch each capture to review it before acceptance.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Submitted document to check.", {
      documentId: s.nonEmptyString("Document ID returned by submit_document_capture."),
    }),
    outputSchema: s.requiredObject("Document extraction progress.", {
      documentId: s.string("Document ID."),
      state: s.stringEnum("Normalized processing state.", ["processing", "completed", "failed"]),
      document: s.looseObject("Document status and its capture IDs."),
    }),
    asyncLifecycle: {
      startActionId: "conta_azul.submit_document_capture",
      statusActionId: "conta_azul.get_document_capture_result",
    },
  }),
  defineProviderAction("conta_azul", {
    name: "list_capture_statuses",
    description: "Get processing statuses for up to twenty uploaded documents.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Document status filters.",
      {
        ids: s.array("Document IDs.", s.string("Document ID."), { minItems: 1, maxItems: 20 }),
        pagina: s.integer("Page number.", { minimum: 1, default: 1 }),
        tamanho_pagina: s.integer("Page size.", { minimum: 1, maximum: 20, default: 10 }),
      },
      { required: ["ids"] },
    ),
    outputSchema: s.looseObject(
      "Document statuses with pagination.",
      {
        itens: s.array("Document statuses.", s.looseObject("Document status and captures.")),
        paginacao: s.looseObject("Pagination details."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "get_capture",
    description: "Get extracted data and the proposed financial event for a capture ID.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: idInput,
    outputSchema: captureOutput,
  }),
  defineProviderAction("conta_azul", {
    name: "accept_capture",
    description:
      "Accept a reviewed capture and create its proposed financial event. Already accepted captures do not return a new financial event.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: idInput,
    outputSchema: s.looseObject(
      "Accepted capture and optional financial event.",
      {
        id: s.string("Capture ID."),
        status: s.string("Capture status."),
        evento_financeiro: s.looseObject("Created financial event, when present."),
      },
      { required: [] },
    ),
  }),
  defineProviderAction("conta_azul", {
    name: "reject_capture",
    description: "Reject a capture and hide its suggested financial event from processing history.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: idInput,
    outputSchema: successOutput,
  }),
];
