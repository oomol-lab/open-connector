import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalRawString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerUserAgent,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
const apiBaseUrl = "https://api.pdfnoodle.com";
async function requestPdfnoodle(
  endpoint: string,
  apiKey: string,
  fetcher: typeof fetch,
  body?: Record<string, unknown>,
) {
  return runProviderRequest(
    { label: "pdf noodle", timeoutMs: endpoint === "/v1/pdf/sync" ? 60000 : undefined },
    async (signal) => {
      const response = await fetcher(`${apiBaseUrl}${endpoint}`, {
        method: body ? "POST" : "GET",
        headers: {
          "authorization": `Bearer ${apiKey}`,
          "accept": "application/json",
          "content-type": "application/json",
          "user-agent": providerUserAgent,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });
      const text = await response.text();
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new ProviderRequestError(
          response.ok ? 502 : response.status,
          "pdf noodle returned a non-JSON response",
          undefined,
          "provider_error",
        );
      }
      const result = requiredResponseRecord(payload, "pdf noodle response");
      if (!response.ok) {
        const message = optionalRawString(result.message) ?? `HTTP ${response.status}`;
        throw new ProviderRequestError(response.status, `pdf noodle: ${message}`, undefined, "provider_error");
      }
      return result;
    },
  );
}
function templateSegment(value: unknown) {
  const id = requiredInputString(value, "templateId");
  if (id === "." || id === "..")
    throw new ProviderRequestError(400, "templateId cannot be a dot path segment", undefined, "invalid_input");
  return encodeURIComponent(id);
}
const handlers: Record<string, ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  list_templates: async (data, { apiKey, fetcher }) => {
    return requestPdfnoodle("/v1/integration/templates", apiKey, fetcher);
  },
  get_template: async (data, { apiKey, fetcher }) => {
    return requestPdfnoodle(`/v1/integration/templates/${templateSegment(data.templateId)}`, apiKey, fetcher);
  },
  get_template_variables: async (data, { apiKey, fetcher }) => {
    return {
      variables: await requestPdfnoodle(
        `/v1/integration/templates/${templateSegment(data.templateId)}/variables`,
        apiKey,
        fetcher,
      ),
    };
  },
  generate_pdf: async (data, { apiKey, fetcher }) => {
    return requestPdfnoodle("/v1/pdf/sync", apiKey, fetcher, data);
  },
  submit_pdf: async (data, { apiKey, fetcher }) => {
    return requestPdfnoodle("/v1/pdf/async", apiKey, fetcher, data);
  },
  get_pdf_status: async (data, { apiKey, fetcher }) => {
    {
      const id = requiredInputString(data.requestId, "requestId");
      if (id === "." || id === "..")
        throw new ProviderRequestError(400, "requestId cannot be a dot path segment", undefined, "invalid_input");
      return requestPdfnoodle(`/v1/pdf/status/${encodeURIComponent(id)}`, apiKey, fetcher);
    }
  },
};
export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher }) {
    await requestPdfnoodle("/v1/integration/templates", input.apiKey, fetcher);
    return { profile: { displayName: "pdf noodle API Key" }, grantedScopes: [], metadata: { apiBaseUrl } };
  },
};
export const executors: ProviderExecutors = defineApiKeyProviderExecutors("pdfnoodle", handlers, {
  skipDnsValidation: true,
});
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "pdfnoodle",
  baseUrl: "https://api.pdfnoodle.com",
  defaultHeaders: { "accept": "application/json", "user-agent": providerUserAgent },
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
});
