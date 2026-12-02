import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { OAuthProviderContext } from "../provider-executors.ts";

import { gunzipSync } from "node:zlib";
import { optionalNumber, optionalRawString, optionalRecord } from "../../core/cast.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { ProviderRequestError, requiredResponseRecord } from "../provider-runtime.ts";
import { blingOperations } from "./actions.ts";
import { blingApiBaseUrl, blingHeaders, buildBlingRequest, requestBling, validateBlingInput } from "./runtime.ts";
export { oauth } from "./oauth.ts";
const invoiceKeys: Record<string, string> = {
  send_invoice: "idNotaFiscal",
  send_consumer_invoice: "idNotaFiscalConsumidor",
  send_service_invoice: "idNotaServico",
};
const handlers = Object.fromEntries(
  blingOperations.map((operation) => [
    operation.name,
    async (parameters: Record<string, unknown>, context: OAuthProviderContext) => {
      validateBlingInput(operation.name, parameters);
      if (operation.name === "download_invoice" && !context.transitFiles)
        throw new ProviderRequestError(400, "File transit is not configured", undefined, "invalid_input");
      const { pathname, init } = buildBlingRequest(operation, parameters, context.accessToken);
      const result = await requestBling(pathname, { ...init, signal: context.signal }, context.fetcher);
      if (operation.name === "download_invoice") {
        const data = requiredResponseRecord(result, "Bling document response").data;
        if (!Array.isArray(data) || data.length === 0)
          throw new ProviderRequestError(
            502,
            "Bling document response is missing documents",
            undefined,
            "provider_error",
          );
        const format = parameters.formato;
        const mimeType = format === "pdf" ? "application/pdf" : "application/xml";
        const files = [];
        for (const [index, value] of data.entries()) {
          const document = requiredResponseRecord(value, "Bling document");
          const encoded = optionalRawString(document.conteudo);
          if (!encoded)
            throw new ProviderRequestError(502, "Bling document is missing conteudo", undefined, "provider_error");
          let bytes: Uint8Array;
          try {
            bytes = gunzipSync(Buffer.from(encoded, "base64"), {
              maxOutputLength: 20 * 1024 * 1024,
            });
          } catch {
            throw new ProviderRequestError(
              502,
              "Bling document is not valid gzip content or exceeds 20 MB",
              undefined,
              "provider_error",
            );
          }
          const suffix = data.length > 1 ? `-${index + 1}` : "";
          const fileName = `invoice-${parameters.chaveAcesso}${suffix}.${format}`;
          const stored = await context.transitFiles!.create(
            new File([Uint8Array.from(bytes)], fileName, { type: mimeType }),
          );
          files.push({ fileId: stored.fileId, downloadUrl: stored.downloadUrl, fileName, mimeType });
        }
        return { files };
      }
      if (operation.name === "get_service_invoice_settings" || operation.name === "update_service_invoice_settings") {
        const settings = optionalRecord(optionalRecord(result)?.data);
        const additional = optionalRecord(settings?.adicionais);
        if (additional) delete additional.cadastroPrefeitura;
      }
      const invoiceKey = invoiceKeys[operation.name];
      if (invoiceKey) return { ...optionalRecord(result), invoiceId: parameters[invoiceKey] };
      if (["get_invoice", "get_consumer_invoice", "get_service_invoice"].includes(operation.name)) {
        const envelope = requiredResponseRecord(result, "Bling invoice response");
        const invoice = requiredResponseRecord(envelope.data, "Bling invoice");
        const status = optionalNumber(invoice.situacao);
        const serviceInvoice = operation.name === "get_service_invoice";
        const issued = serviceInvoice ? [1, 2] : [5, 6, 7];
        const failed = serviceInvoice ? [3] : [2, 4, 9, 11];
        const processing = serviceInvoice ? [0] : [1, 3, 8, 10];
        const state =
          status != null && issued.includes(status)
            ? "issued"
            : status != null && failed.includes(status)
              ? "failed"
              : status != null && processing.includes(status)
                ? "processing"
                : "unknown";
        return { ...envelope, state };
      }
      if (
        ["list_marketplace_listings", "get_listing_category_attributes", "list_salespeople"].includes(operation.name)
      ) {
        const envelope = requiredResponseRecord(result, "Bling collection response");
        const data = envelope.data;
        if (data == null)
          throw new ProviderRequestError(502, "Bling collection response is missing data", undefined, "provider_error");
        return {
          ...envelope,
          data: Array.isArray(data) ? data : [requiredResponseRecord(data, "Bling collection item")],
        };
      }
      if (operation.method === "GET" || operation.operationType === "read") return result;
      return { ...optionalRecord(result), success: true };
    },
  ]),
);
export const executors: ProviderExecutors = defineOAuthProviderExecutors("bling", handlers);
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "bling",
  baseUrl: blingApiBaseUrl,
  auth: { type: "oauth_bearer" },
  defaultHeaders: blingHeaders,
  skipDnsValidation: true,
});
export const credentialValidators: CredentialValidators = {
  async oauth2(input, { fetcher, signal }) {
    const payload = requiredResponseRecord(
      await requestBling(
        "/empresas/me/dados-basicos",
        { headers: { ...blingHeaders, authorization: "Bearer " + input.accessToken }, signal },
        fetcher,
      ),
      "Bling company response",
    );
    const company = requiredResponseRecord(payload.data, "Bling company");
    const id = optionalRawString(company.id);
    if (!id) throw new ProviderRequestError(502, "Bling company response is missing id", undefined, "provider_error");
    return {
      profile: { accountId: id, displayName: optionalRawString(company.nome) ?? "Bling Company" },
      metadata: { companyId: id },
    };
  },
};
