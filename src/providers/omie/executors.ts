import type {
  CredentialValidators,
  ProviderExecutors,
  ProviderProxyExecutor,
  ResolvedCredential,
} from "../../core/types.ts";

import { looseArray, optionalRawString, optionalRecord } from "../../core/cast.ts";
import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
type ApiKeyCredential = Extract<
  ResolvedCredential,
  {
    authType: "api_key";
  }
>;
const baseUrl = "https://app.omie.com.br/api/v1/";
const routes: Record<
  string,
  {
    endpoint: string;
    call: string;
  }
> = {
  list_customers: { endpoint: "geral/clientes/", call: "ListarClientes" },
  get_customer: { endpoint: "geral/clientes/", call: "ConsultarCliente" },
  create_customer: { endpoint: "geral/clientes/", call: "IncluirCliente" },
  update_customer: { endpoint: "geral/clientes/", call: "AlterarCliente" },
  delete_customer: { endpoint: "geral/clientes/", call: "ExcluirCliente" },
  list_products: { endpoint: "geral/produtos/", call: "ListarProdutos" },
  get_product: { endpoint: "geral/produtos/", call: "ConsultarProduto" },
  create_product: { endpoint: "geral/produtos/", call: "IncluirProduto" },
  update_product: { endpoint: "geral/produtos/", call: "AlterarProduto" },
  delete_product: { endpoint: "geral/produtos/", call: "ExcluirProduto" },
};
interface OmieCredentials {
  apiKey: string;
  appSecret: string;
}
async function execute(
  actionName: string,
  params: Record<string, unknown>,
  apiKey: string,
  fetcher: typeof fetch,
  credential: ApiKeyCredential,
  signal?: AbortSignal,
) {
  const route = routes[actionName]!;
  if (actionName === "list_customers" || actionName === "list_products") {
    params = { pagina: 1, registros_por_pagina: 50, apenas_importado_api: "N", ...params };
    if (actionName === "list_products") params = { filtrar_apenas_omiepdv: "N", ...params };
  }
  return requestOmie(
    route.endpoint,
    route.call,
    params,
    { apiKey, appSecret: requiredInputString(credential.values.appSecret, "appSecret") },
    fetcher,
    signal,
  );
}
export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const result = await requestOmie(
      "geral/empresas/",
      "ListarEmpresas",
      { pagina: 1, registros_por_pagina: 1 },
      { apiKey: input.apiKey, appSecret: requiredInputString(input.values.appSecret, "appSecret") },
      fetcher,
      signal,
    );
    const company = optionalRecord(looseArray(result.empresas_cadastro)[0]);
    return {
      profile: {
        displayName: optionalRawString(company?.nome_fantasia) || optionalRawString(company?.razao_social) || "Omie",
      },
      grantedScopes: [],
      metadata: {},
    };
  },
};
export const executors: ProviderExecutors = defineProviderExecutors({
  service: "omie",
  handlers: Object.fromEntries(
    Object.keys(routes).map((name) => [
      name,
      (
        input: Record<string, unknown>,
        context: {
          credential: ApiKeyCredential;
          fetcher: typeof fetch;
          signal?: AbortSignal;
        },
      ) => execute(name, input, context.credential.apiKey, context.fetcher, context.credential, context.signal),
    ]),
  ),
  async createContext(context, fetcher) {
    return { credential: await requireApiKeyCredential(context, "omie"), fetcher, signal: context.signal };
  },
  skipDnsValidation: true,
});
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "omie",
  baseUrl: "https://app.omie.com.br/api/v1/",
  defaultHeaders: { "accept": "application/json", "content-type": "application/json" },
  auth: { type: "none" },
  skipDnsValidation: true,
  async customizeRequest({ context, body, setBody }) {
    const credential = await requireApiKeyCredential(context, "omie");
    const data = optionalRecord(body);
    if (!data) throw new ProviderRequestError(400, "Omie proxy requires a JSON object containing call and param");
    setBody({
      ...data,
      app_key: credential.apiKey,
      app_secret: requiredInputString(credential.values.appSecret, "appSecret"),
    });
  },
});
async function requestOmie(
  endpoint: string,
  call: string,
  params: Record<string, unknown>,
  credential: OmieCredentials,
  fetcher: typeof fetch,
  parentSignal?: AbortSignal,
) {
  return runProviderRequest({ label: "Omie", signal: parentSignal }, async (signal) => {
    const response = await fetcher(new URL(endpoint, baseUrl), {
      method: "POST",
      signal,
      headers: { "accept": "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        call,
        app_key: credential.apiKey,
        app_secret: credential.appSecret,
        param: [params],
      }),
    });
    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ProviderRequestError(
        response.ok ? 502 : response.status,
        `Omie returned a non-JSON response (HTTP ${response.status})`,
        undefined,
        "provider_error",
      );
    }
    const record = requiredResponseRecord(payload, "Omie response");
    const code = optionalRawString(record.faultcode) ?? optionalRawString(record.codigo_status);
    const failedStatus = record.codigo_status !== undefined && String(record.codigo_status) !== "0";
    if (!response.ok || record.faultstring !== undefined || record.faultcode !== undefined || failedStatus) {
      const detail =
        optionalRawString(record.faultstring) ??
        optionalRawString(record.descricao_status) ??
        optionalRawString(record.message) ??
        `HTTP ${response.status}`;
      const message = `Omie${code ? ` (${code})` : ""}: ${detail}`
        .split(credential.apiKey)
        .join("[REDACTED]")
        .split(credential.appSecret)
        .join("[REDACTED]");
      throw new ProviderRequestError(
        response.ok ? 502 : response.status,
        message,
        undefined,
        response.status === 429 ? "rate_limited" : "provider_error",
      );
    }
    return record;
  });
}
