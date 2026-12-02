import type {
  CredentialValidators,
  ProviderExecutors,
  ProviderProxyExecutor,
  ResolvedCredential,
} from "../../core/types.ts";

import { optionalRawString, optionalRecord } from "../../core/cast.ts";
import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  isAbortLikeError,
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
const baseUrl = "https://app.suitedash.com/secure-api/";
const routes: Record<string, string> = {
  list_contacts: "contacts",
  get_contact: "contact",
  get_contact_meta: "contact/meta",
  list_companies: "companies",
  get_company: "company",
  get_company_meta: "company/meta",
};
async function request(url: URL, apiKey: string, publicId: string, fetcher: typeof fetch) {
  return runProviderRequest({ label: "SuiteDash" }, async (signal) => {
    const response = await fetcher(url, {
      signal,
      headers: { "X-Secret-Key": apiKey, "X-Public-ID": publicId, "accept": "application/json" },
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (isAbortLikeError(error)) throw error;
      throw new ProviderRequestError(
        response.ok ? 502 : response.status,
        "SuiteDash returned an invalid JSON response",
        undefined,
        "provider_error",
      );
    }
    if (!response.ok) {
      const body = optionalRecord(payload);
      throw new ProviderRequestError(
        response.status,
        optionalRawString(body?.message) ?? "SuiteDash request failed",
        undefined,
        "provider_error",
      );
    }
    if (payload !== null) {
      const body = requiredResponseRecord(payload, "SuiteDash response");
      if (body.success === false) {
        throw new ProviderRequestError(
          502,
          optionalRawString(body.message) ?? "SuiteDash reported failure",
          undefined,
          "provider_error",
        );
      }
    }
    return payload;
  });
}
async function execute(
  actionName: string,
  values: Record<string, unknown>,
  apiKey: string,
  fetcher: typeof fetch,
  credential: ApiKeyCredential,
) {
  const route = routes[actionName]!;
  const identifier = optionalRawString(values.identifier);
  if (identifier === "." || identifier === "..")
    throw new ProviderRequestError(400, "identifier must not be a dot path segment", undefined, "invalid_input");
  const url = new URL(identifier === undefined ? route : `${route}/${encodeURIComponent(identifier)}`, baseUrl);
  for (const [key, value] of Object.entries(values)) {
    if (key !== "identifier" && value !== undefined) url.searchParams.set(key, String(value));
  }
  const lower = optionalRawString(values.createdMin);
  const upper = optionalRawString(values.createdMax);
  if (lower && upper && Date.parse(lower) >= Date.parse(upper))
    throw new ProviderRequestError(400, "createdMin must precede createdMax", undefined, "invalid_input");
  const payload = await request(url, apiKey, requiredInputString(credential.values.publicId, "publicId"), fetcher);
  if (actionName.endsWith("_meta")) return { attributes: payload };
  return requiredResponseRecord(payload, "SuiteDash response");
}
export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher }) {
    await request(
      new URL("contact/meta", baseUrl),
      requiredInputString(input.apiKey, "apiKey"),
      requiredInputString(input.values.publicId, "publicId"),
      fetcher,
    );
    return { profile: { displayName: "SuiteDash API Key" }, metadata: {} };
  },
};
export const executors: ProviderExecutors = defineProviderExecutors({
  service: "suitedash",
  handlers: Object.fromEntries(
    Object.keys(routes).map((name) => [
      name,
      (
        input: Record<string, unknown>,
        context: {
          credential: ApiKeyCredential;
          fetcher: typeof fetch;
        },
      ) => execute(name, input, context.credential.apiKey, context.fetcher, context.credential),
    ]),
  ),
  async createContext(context, fetcher) {
    return { credential: await requireApiKeyCredential(context, "suitedash"), fetcher };
  },
  skipDnsValidation: true,
});
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "suitedash",
  baseUrl: "https://app.suitedash.com/secure-api/",
  defaultHeaders: { accept: "application/json" },
  auth: {
    type: "credential_headers",
    headers: [
      { name: "X-Secret-Key", source: { type: "api_key" } },
      { name: "X-Public-ID", source: { type: "credential_value", name: "publicId" } },
    ],
  },
  skipDnsValidation: true,
});
