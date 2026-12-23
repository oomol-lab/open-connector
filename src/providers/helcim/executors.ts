import type { ProviderExecutors, CredentialValidators, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  runProviderRequest,
} from "../provider-runtime.ts";

const baseUrl = "https://api.helcim.com/v2";
async function request(
  input: Record<string, unknown>,
  context: Parameters<Parameters<typeof defineApiKeyProviderExecutors>[1][string]>[1],
  method: string,
  path: string | URL,
): Promise<unknown> {
  return runProviderRequest({ label: "Helcim", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(new URL(path, `${baseUrl}/`), {
      method,
      headers: {
        "accept": "application/json",
        "api-token": context.apiKey,
        "content-type": "application/json",
        "user-agent": providerUserAgent,
      },
      body: method === "GET" ? undefined : JSON.stringify(input),
      signal,
    });
    if (!response.ok)
      throw new ProviderRequestError(
        response.status,
        `Helcim request failed with status ${response.status}`,
        await readProviderErrorBody(response, "Helcim", signal),
      );
    try {
      return await response.json();
    } catch (error) {
      // Aborts and broken bodies are left to runProviderRequest.
      if (!(error instanceof SyntaxError)) throw error;
      throw providerResponseError("Helcim returned invalid JSON");
    }
  });
}
const handlers: ProviderActionHandlers<"helcim", ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  async list_customers(input, context) {
    const url = new URL("customers", `${baseUrl}/`);
    for (const [key, value] of Object.entries(input))
      if (value !== undefined)
        url.searchParams.set(key, key === "includeCards" ? (value ? "yes" : "no") : String(value));
    return { customers: await request({}, context, "GET", url) };
  },
  async get_customer(input, context) {
    return { customer: await request({}, context, "GET", `customers/${input.customerId}`) };
  },
  async create_customer(input, context) {
    if (!input.contactName && !input.businessName)
      throw new ProviderRequestError(400, "Helcim requires contactName, businessName, or both");
    return { customer: await request(input, context, "POST", "customers") };
  },
  async update_customer(input, context) {
    const { customerId, ...body } = input;
    return { customer: await request(body, context, "PUT", `customers/${customerId}`) };
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors("helcim", handlers, {
  skipDnsValidation: true,
});
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "helcim",
  baseUrl,
  auth: { type: "api_key_header", name: "api-token" },
  skipDnsValidation: true,
  customizeRequest({ headers }) {
    headers.set("accept", "application/json");
    headers.set("content-type", "application/json");
    headers.set("user-agent", providerUserAgent);
  },
});
export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const payload = (await request({}, { apiKey: input.apiKey, fetcher, signal }, "GET", "connection-test")) as Record<
      string,
      unknown
    >;
    return {
      profile: { accountId: "api_key", displayName: "Helcim API Token" },
      metadata: { apiBaseUrl: baseUrl, validationEndpoint: "/connection-test", connectionMessage: payload.message },
    };
  },
};
