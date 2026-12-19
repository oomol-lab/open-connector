import type { OAuthProviderContext } from "../provider-executors.ts";
import type { ContaAzulActionHandler } from "./runtime.ts";

import { optionalRawString, optionalRecord } from "../../core/cast.ts";
import { readBoundedResponseBytes } from "../../core/request.ts";
import { createStreamingMultipartBody, fetchUploadWithRedirects, withUploadSource } from "../provider-files.ts";
import {
  ProviderRequestError,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
import { contaAzulApiBaseUrl, encodeContaAzulId, readContaAzulResponse, requestBusinessApi } from "./runtime.ts";
export const documentHandlers: Record<string, ContaAzulActionHandler> = {
  download_sale_pdf: (input, context) =>
    downloadDocument(`/v1/venda/${encodeContaAzulId(input.id, "id")}/imprimir`, "sale", context),
  download_charge_pdf: (input, context) =>
    downloadDocument(`/v1/financeiro/cobrancas/${encodeContaAzulId(input.id, "id")}/imprimir`, "charge", context),
  download_invoice: (input, context) =>
    downloadDocument(`/v1/notas-fiscais/${encodeContaAzulId(input.chave, "chave")}`, "invoice", context),
  async submit_document_capture(input, context) {
    const fileName = requiredInputString(input.fileName, "fileName");
    const extension = fileName.split(".").at(-1)?.toLowerCase();
    const mimeTypes: Record<string, string> = {
      pdf: "application/pdf",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      png: "image/png",
      bmp: "image/bmp",
    };
    const mimeType = mimeTypes[extension ?? ""];
    if (!mimeType)
      throw new ProviderRequestError(400, "Document must be a PDF, JPEG, PNG, or BMP", undefined, "invalid_input");
    const description = optionalRawString(input.descricao);
    const fields = description !== undefined ? [{ name: "descricao", value: description }] : [];
    const result = requiredResponseRecord(
      await withUploadSource(
        {
          url: requiredInputString(input.fileUrl, "fileUrl"),
          fieldName: "fileUrl",
          maximumBytes: 10 * 1024 * 1024,
        },
        context,
        (source) => {
          const multipart = createStreamingMultipartBody(
            {
              name: "arquivo",
              fileName,
              contentType: mimeType,
              body: source.body,
              openBody: source.openBody,
              size: source.size,
            },
            fields,
          );
          return runProviderRequest({ label: "Conta Azul", signal: context.signal }, async (signal) => {
            const response = await fetchUploadWithRedirects(
              context.fetcher,
              `${contaAzulApiBaseUrl}/v1/captura/documentos`,
              {
                method: "POST",
                headers: {
                  "authorization": `Bearer ${context.accessToken}`,
                  "accept": "application/json",
                  "content-type": multipart.contentType,
                },
                signal,
              },
              multipart.openBody,
              multipart.contentLength,
            );
            return readContaAzulResponse(response);
          });
        },
      ),
      "Conta Azul document",
    );
    const documentId = optionalRawString(result.id);
    if (!documentId)
      throw new ProviderRequestError(502, "Conta Azul document response is missing id", undefined, "provider_error");
    return { documentId, nome: optionalRawString(result.nome) };
  },
  async get_document_capture_result(input, context) {
    const documentId = requiredInputString(input.documentId, "documentId");
    const result = requiredResponseRecord(
      await requestBusinessApi(
        context.accessToken,
        "GET",
        "/v1/captura/documentos/status",
        context.fetcher,
        undefined,
        { ids: documentId, pagina: 1, tamanho_pagina: 20 },
      ),
      "Conta Azul document status",
    );
    const documents = result.itens;
    if (!Array.isArray(documents))
      throw new ProviderRequestError(502, "Conta Azul document status is missing itens", undefined, "provider_error");
    const document = documents.map(optionalRecord).find((item) => item?.id_documento === documentId);
    if (!document)
      throw new ProviderRequestError(
        502,
        "Conta Azul did not return the requested document",
        undefined,
        "provider_error",
      );
    const status = optionalRawString(document.status_documento);
    if (!status)
      throw new ProviderRequestError(
        502,
        "Conta Azul document status is missing status_documento",
        undefined,
        "provider_error",
      );
    const captures = Array.isArray(document.capturas) ? document.capturas.map(optionalRecord) : [];
    const waiting = captures.some((capture) => capture?.status_captura === "PROCESSANDO");
    const state =
      status === "ERRO" || status === "EXCLUIDO"
        ? "failed"
        : ["PRONTO", "IGNORADO", "RESOLVIDO"].includes(status ?? "")
          ? waiting
            ? "processing"
            : "completed"
          : "processing";
    return { documentId, state, document };
  },
  list_capture_statuses: (input, context) =>
    requestBusinessApi(context.accessToken, "GET", "/v1/captura/documentos/status", context.fetcher, undefined, {
      ...input,
      ids: (input.ids as string[]).join(","),
    }),
  get_capture: (input, context) =>
    requestBusinessApi(context.accessToken, "GET", `/v1/captura/${encodeContaAzulId(input.id, "id")}`, context.fetcher),
  accept_capture: (input, context) =>
    requestBusinessApi(
      context.accessToken,
      "POST",
      `/v1/captura/${encodeContaAzulId(input.id, "id")}`,
      context.fetcher,
    ),
  async reject_capture(input, context) {
    await requestBusinessApi(
      context.accessToken,
      "DELETE",
      `/v1/captura/${encodeContaAzulId(input.id, "id")}`,
      context.fetcher,
    );
    return { success: true };
  },
};
async function downloadDocument(pathname: string, name: string, context: OAuthProviderContext) {
  const transit = context.transitFiles;
  if (!transit) throw new ProviderRequestError(400, "File transit is not configured", undefined, "invalid_input");
  return runProviderRequest({ label: "Conta Azul file download" }, async (signal) => {
    const response = await context.fetcher(`${contaAzulApiBaseUrl}${pathname}`, {
      headers: {
        authorization: `Bearer ${context.accessToken}`,
        accept: "application/pdf, application/xml, application/zip",
      },
      signal,
    });
    if (!response.ok) await readContaAzulResponse(response);
    const bytes = await readBoundedResponseBytes(response, {
      maxBytes: transit.maxBytes,
      fieldName: "Conta Azul document",
      signal,
      createError: (message) => new ProviderRequestError(502, message, undefined, "provider_error"),
    });
    const prefix = new TextDecoder().decode(bytes.subarray(0, 100)).trimStart();
    const format = prefix.startsWith("%PDF-")
      ? { mimeType: "application/pdf", extension: "pdf" }
      : bytes[0] === 0x50 && bytes[1] === 0x4b
        ? { mimeType: "application/zip", extension: "zip" }
        : prefix.startsWith("<?xml") || prefix.startsWith("<nfeProc") || prefix.startsWith("<NFe")
          ? { mimeType: "application/xml", extension: "xml" }
          : undefined;
    if (!format || (name !== "invoice" && format.extension !== "pdf"))
      throw new ProviderRequestError(
        502,
        "Conta Azul returned an unsupported download format",
        undefined,
        "provider_error",
      );
    const { mimeType, extension } = format;
    const fileName = `${name}.${extension}`;
    const stored = await transit.create(new File([Uint8Array.from(bytes)], fileName, { type: mimeType }));
    return { fileId: stored.fileId, downloadUrl: stored.downloadUrl, fileName, mimeType };
  });
}
