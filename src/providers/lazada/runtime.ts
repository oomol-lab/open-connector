import type { OAuthTokenResult } from "../../oauth/oauth-token.ts";
import type { ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderProxyRequestCustomizationInput } from "../provider-proxy.ts";
import type { LazadaCountry } from "./countries.ts";

import { hmacHex } from "../../core/aws-sigv4.ts";
import {
  compactObject,
  looseArray,
  optionalBoolean,
  optionalNumberLike,
  optionalRawString,
  optionalRecord,
  optionalScalarString,
  recordOrEmpty,
  requiredString,
} from "../../core/cast.ts";
import { requireOAuthCredential } from "../provider-credentials.ts";
import {
  isAbortLikeError,
  ProviderRequestError,
  providerResponseError,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
import { lazadaCountryOrigins, lazadaSupportedCountries } from "./countries.ts";
interface LazadaClient {
  clientId: string;
  clientSecret: string;
  extra?: Record<string, string>;
}
const lazadaAuthOrigin: "https://auth.lazada.com" = "https://auth.lazada.com";
const allowedOriginSet = new Set<string>(Object.values(lazadaCountryOrigins));
const reservedAuthParams = new Set(["app_key", "access_token", "timestamp", "sign_method", "sign", "app_secret"]);
interface LazadaCountryUserEntry {
  country?: string;
  sellerId?: string;
  userId?: string;
  shortCode?: string;
}
interface LazadaRequestInput {
  accessToken: string;
  clientConfig: LazadaClient | undefined;
  country: LazadaCountry;
  method: "GET" | "POST";
  apiPath: string;
  query?: Record<string, string | undefined>;
  form?: Record<string, string | undefined>;
  fetcher: typeof fetch;
}

function normalizeLazadaCountry(value: unknown): LazadaCountry | undefined {
  const raw = optionalRawString(value)?.trim().toUpperCase();
  if (!raw || !Object.hasOwn(lazadaCountryOrigins, raw)) {
    return undefined;
  }
  return raw as LazadaCountry;
}
export function resolveLazadaCountry(value: unknown, fallback: LazadaCountry = "SG"): LazadaCountry {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return fallback;
  }
  const normalized = normalizeLazadaCountry(value);
  if (!normalized) {
    throw new ProviderRequestError(
      400,
      `Unsupported Lazada country: ${String(value)}. Supported countries: ${lazadaSupportedCountries.join(", ")}`,
      undefined,
      "invalid_input",
    );
  }
  return normalized;
}
export function resolveLazadaApiBaseUrl(country: unknown): string {
  return `${lazadaCountryOrigins[resolveLazadaCountry(country)]}/rest`;
}
function requireLazadaClient(config: Partial<LazadaClient> | undefined): {
  clientId: string;
  clientSecret: string;
} {
  const clientId = config?.clientId?.trim();
  const clientSecret = config?.clientSecret?.trim();
  if (!clientId || !clientSecret) {
    throw new ProviderRequestError(
      400,
      "Lazada requires your App Key (Client ID) and App Secret (Client Secret)",
      undefined,
      "invalid_input",
    );
  }
  return { clientId, clientSecret };
}
function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
function signLazadaRequest(
  apiPath: string,
  params: Record<string, string | undefined>,
  appSecret: string,
  rawBody: string = "",
): string {
  const sortedKeys = Object.keys(params)
    .filter((key) => key !== "sign" && params[key] !== undefined)
    .sort(compareCodePoints);
  let baseString = apiPath;
  for (const key of sortedKeys) {
    baseString += `${key}${params[key]}`;
  }
  if (rawBody) {
    baseString += rawBody;
  }
  return hmacHex(appSecret, baseString).toUpperCase();
}
async function readLazadaResponse(
  response: Response,
  options?: {
    allowMissingCode?: boolean;
  },
): Promise<Record<string, unknown>> {
  let payload: Record<string, unknown>;
  try {
    payload = requiredResponseRecord(await response.json(), "Lazada response");
  } catch (error) {
    if (isAbortLikeError(error)) {
      throw error;
    }
    if (response.status === 429) {
      throw new ProviderRequestError(429, "Lazada rate limit exceeded (HTTP 429)", undefined, "rate_limited");
    }
    throw new ProviderRequestError(
      response.ok ? 502 : response.status,
      "Lazada returned an invalid JSON response",
      undefined,
      "provider_error",
    );
  }
  const code = optionalScalarString(payload.code);
  const hasErrorCode = code !== undefined ? code !== "0" : !options?.allowMissingCode;
  if (!response.ok || hasErrorCode) {
    const message = optionalRawString(payload.message) || optionalRawString(payload.detail) || "Request failed";
    const requestId = optionalRawString(payload.request_id);
    const label = code ?? String(response.status);
    const detail = requestId ? `Lazada ${label}: ${message} (request_id: ${requestId})` : `Lazada ${label}: ${message}`;
    if (
      response.status === 429 ||
      ["ApiCallLimit", "SellerCallLimit", "AppCallLimit", "AppApiCallLimit"].includes(code ?? "")
    ) {
      throw new ProviderRequestError(429, detail, undefined, "rate_limited");
    }
    throw new ProviderRequestError(response.ok ? 502 : response.status, detail, undefined, "provider_error");
  }
  return payload;
}
function normalizeCountryUserInfo(raw: unknown): LazadaCountryUserEntry[] {
  const items: LazadaCountryUserEntry[] = [];
  for (const entry of looseArray(raw)) {
    const obj = optionalRecord(entry);
    if (!obj) {
      continue;
    }
    const normalized = compactObject({
      country: optionalRawString(obj.country),
      sellerId: optionalScalarString(obj.seller_id),
      userId: optionalScalarString(obj.user_id),
      shortCode: optionalRawString(obj.short_code),
    });
    if (Object.keys(normalized).length > 0) {
      items.push(normalized);
    }
  }
  return items;
}
export async function requestLazadaToken(
  apiPath: "/auth/token/create" | "/auth/token/refresh",
  config: LazadaClient,
  businessParams: Record<string, string>,
  fetcher: typeof fetch,
  options?: {
    fallbackRefreshToken?: string;
    previousProviderScopes?: string[];
  },
): Promise<OAuthTokenResult> {
  const client = requireLazadaClient(config);
  const params: Record<string, string> = {
    ...businessParams,
    app_key: client.clientId,
    sign_method: "sha256",
    timestamp: String(Date.now()),
  };
  const sign = signLazadaRequest(apiPath, params, client.clientSecret);
  const url = new URL(`/rest${apiPath}`, lazadaAuthOrigin);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  url.searchParams.set("sign", sign);
  const payload = await runProviderRequest({ label: "Lazada token" }, async (signal) => {
    let response: Response;
    try {
      response = await fetcher(url, {
        method: "GET",
        headers: { accept: "application/json" },
        signal,
        redirect: "manual",
      });
    } catch (error) {
      if (isAbortLikeError(error)) {
        throw error;
      }
      throw new ProviderRequestError(502, "Lazada token request failed", undefined, "provider_error");
    }
    return readLazadaResponse(response, { allowMissingCode: true });
  });
  const accessToken = requiredString(payload.access_token, "Lazada access_token", providerResponseError);
  const returnedRefreshToken = optionalRawString(payload.refresh_token)?.trim();
  const refreshToken =
    apiPath === "/auth/token/create"
      ? requiredString(returnedRefreshToken, "Lazada refresh_token", providerResponseError)
      : returnedRefreshToken || options?.fallbackRefreshToken || "";
  if (!refreshToken) {
    throw new ProviderRequestError(502, "Lazada refresh_token is required", undefined, "provider_error");
  }
  const expiresIn = optionalNumberLike(payload.expires_in);
  if (expiresIn === undefined || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new ProviderRequestError(
      502,
      "Lazada token response is missing a valid expires_in",
      undefined,
      "provider_error",
    );
  }
  const refreshExpiresIn = optionalNumberLike(payload.refresh_expires_in);
  const countryUserInfo = normalizeCountryUserInfo(payload.country_user_info_list ?? payload.country_user_info);
  const authorizedCountries = Array.from(
    new Set(
      countryUserInfo
        .map((entry) => normalizeLazadaCountry(entry.country))
        .filter((entry): entry is LazadaCountry => entry !== undefined),
    ),
  );
  const configuredCountry = resolveLazadaCountry(config.extra?.country, "SG");
  const countryFromPayload = normalizeLazadaCountry(payload.country);
  const countryFromAuthorized =
    authorizedCountries.length === 0
      ? undefined
      : authorizedCountries.includes(configuredCountry)
        ? configuredCountry
        : lazadaSupportedCountries.find((country) => authorizedCountries.includes(country));
  const resolvedFromResponse = countryFromPayload ?? countryFromAuthorized;
  const resolvedCountry = resolvedFromResponse ?? (apiPath === "/auth/token/create" ? configuredCountry : undefined);
  const providerMetadata =
    resolvedCountry === undefined
      ? undefined
      : compactObject({
          country: resolvedCountry,
          rawCountry: optionalRawString(payload.country),
          account: optionalRawString(payload.account),
          accountId: optionalScalarString(payload.account_id),
          accountPlatform: optionalRawString(payload.account_platform),
          countryUserInfo: countryUserInfo.length > 0 ? countryUserInfo : undefined,
          refreshExpiresAt:
            refreshExpiresIn !== undefined && Number.isFinite(refreshExpiresIn) && refreshExpiresIn > 0
              ? new Date(Date.now() + refreshExpiresIn * 1000).toISOString()
              : undefined,
        });
  return {
    accessToken,
    refreshToken,
    tokenType: "Bearer",
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    metadata: { ...providerMetadata, grantedScopes: options?.previousProviderScopes ?? [] },
    providerSecret: { clientId: client.clientId, clientSecret: client.clientSecret, country: config.extra?.country },
  };
}
function serializeProxyParamValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "object" && value !== null) {
    return JSON.stringify(value);
  }
  return String(value);
}
export async function applyLazadaProxyAuth(input: ProviderProxyRequestCustomizationInput): Promise<void> {
  const credential = await requireOAuthCredential(input.context, "lazada");
  const client = readSigningClient(credential.providerSecret);
  const accessToken = credential.accessToken.trim();
  if (!accessToken) {
    throw new ProviderRequestError(400, "Lazada requires an access token", undefined, "invalid_input");
  }
  if (!allowedOriginSet.has(input.url.origin) || input.url.username || input.url.password) {
    throw new ProviderRequestError(
      400,
      "Lazada proxy requests must use an official regional API origin",
      undefined,
      "invalid_input",
    );
  }
  if (!input.url.pathname.startsWith("/rest/") || input.url.pathname.length <= "/rest/".length) {
    throw new ProviderRequestError(400, "Lazada API path must start with /rest/", undefined, "invalid_input");
  }
  const apiPath = input.url.pathname.slice("/rest".length);
  for (const key of reservedAuthParams) {
    input.url.searchParams.delete(key);
  }
  input.url.searchParams.set("app_key", client.clientId);
  input.url.searchParams.set("access_token", accessToken);
  input.url.searchParams.set("timestamp", String(Date.now()));
  input.url.searchParams.set("sign_method", "sha256");
  const signParams: Record<string, string> = {};
  for (const [key, value] of input.url.searchParams.entries()) {
    signParams[key] = value;
  }
  let rawBody = "";
  if (input.method !== "GET" && input.body !== undefined && input.body !== null) {
    const contentType = input.headers.get("content-type");
    const mediaType = contentType ? contentType.split(";", 1)[0]!.trim().toLowerCase() : "";
    const bodyObj = optionalRecord(input.body);
    if (bodyObj && (mediaType === "" || mediaType === "application/x-www-form-urlencoded")) {
      const form = new URLSearchParams();
      for (const [key, value] of Object.entries(bodyObj)) {
        if (value === undefined || reservedAuthParams.has(key)) {
          continue;
        }
        const serialized = serializeProxyParamValue(value);
        form.append(key, serialized);
        signParams[key] = serialized;
      }
      input.headers.set("content-type", "application/x-www-form-urlencoded;charset=utf-8");
      input.setBody(form.toString());
    } else if (typeof input.body === "string" && mediaType === "application/x-www-form-urlencoded") {
      const form = new URLSearchParams(input.body);
      for (const key of reservedAuthParams) {
        form.delete(key);
      }
      for (const [key, value] of form.entries()) {
        signParams[key] = value;
      }
      input.setBody(form.toString());
    } else {
      rawBody = typeof input.body === "string" ? input.body : JSON.stringify(input.body);
      if (typeof input.body !== "string") {
        input.setBody(rawBody);
      }
    }
  }
  const sign = signLazadaRequest(apiPath, signParams, client.clientSecret, rawBody);
  input.url.searchParams.set("sign", sign);
}
export async function requestLazadaApi(input: LazadaRequestInput): Promise<Record<string, unknown>> {
  const client = requireLazadaClient(input.clientConfig);
  const accessToken = requiredInputString(input.accessToken, "accessToken");
  const systemParams: Record<string, string> = {
    app_key: client.clientId,
    access_token: accessToken,
    timestamp: String(Date.now()),
    sign_method: "sha256",
  };
  const signParams: Record<string, string | undefined> = {
    ...systemParams,
    ...input.query,
    ...input.form,
  };
  const sign = signLazadaRequest(input.apiPath, signParams, client.clientSecret);
  const url = new URL(`${resolveLazadaApiBaseUrl(input.country)}${input.apiPath}`);
  for (const [key, value] of Object.entries(systemParams)) {
    url.searchParams.set(key, value);
  }
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, value);
    }
  }
  url.searchParams.set("sign", sign);
  const headers: Record<string, string> = { accept: "application/json" };
  let body: string | undefined;
  if (input.method === "POST" && input.form) {
    const formParams = new URLSearchParams();
    for (const [key, value] of Object.entries(input.form)) {
      if (value !== undefined) {
        formParams.set(key, value);
      }
    }
    headers["content-type"] = "application/x-www-form-urlencoded;charset=utf-8";
    body = formParams.toString();
  }
  return runProviderRequest({ label: "Lazada" }, async (signal) => {
    const response = await input.fetcher(url, {
      method: input.method,
      headers,
      body,
      signal,
      redirect: "manual",
    });
    return readLazadaResponse(response);
  });
}
function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
function xmlTag(name: string, value: string | number | undefined): string {
  if (value === undefined) {
    return "";
  }
  return `<${name}>${escapeXml(String(value))}</${name}>`;
}
function isPositiveDigits(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  let hasNonZero = false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) {
      return false;
    }
    if (code !== 48) {
      hasNonZero = true;
    }
  }
  return hasNonZero;
}
class RawJsonNumber {
  readonly raw: string;
  constructor(raw: string) {
    this.raw = raw;
  }
}
function serializeLazadaJson(value: unknown): string {
  if (value instanceof RawJsonNumber) {
    return value.raw;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : serializeLazadaJson(item))).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries: string[] = [];
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${serializeLazadaJson(item)}`);
    }
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}
function parsePositiveIntegerLiteral(raw: unknown, fieldName: string): string {
  const trimmed = requiredInputString(optionalScalarString(raw), fieldName);
  if (!isPositiveDigits(trimmed)) {
    throw new ProviderRequestError(400, `${fieldName} must be a positive integer`, undefined, "invalid_input");
  }
  return BigInt(trimmed).toString();
}
function parseOrderIdValue(raw: unknown, fieldName: string): RawJsonNumber {
  return new RawJsonNumber(parsePositiveIntegerLiteral(raw, fieldName));
}
function buildMultiWarehouseXml(
  entries: unknown,
  quantityField: "SellableQuantity" | "Quantity",
  includePrice: boolean,
): string {
  const items = looseArray(entries);
  if (items.length === 0) {
    return "";
  }
  const parts: string[] = [];
  for (const item of items) {
    const record = recordOrEmpty(item);
    const warehouseCode = requiredInputString(record.warehouse_code, "multi_warehouse_inventories[].warehouse_code");
    const quantity = optionalNumberLike(
      quantityField === "SellableQuantity" ? record.sellable_quantity : record.quantity,
    );
    const price = includePrice ? optionalNumberLike(record.price) : undefined;
    if (quantity === undefined && price === undefined) {
      throw new ProviderRequestError(
        400,
        "Each multi-warehouse entry must specify quantity or price",
        undefined,
        "invalid_input",
      );
    }
    parts.push(
      `<MultiWarehouseInventory>${xmlTag("WarehouseCode", warehouseCode)}${xmlTag(quantityField, quantity)}${xmlTag("Price", price)}</MultiWarehouseInventory>`,
    );
  }
  return `<MultiWarehouseInventories>${parts.join("")}</MultiWarehouseInventories>`;
}
function requireSkuIdentity(record: Record<string, unknown>) {
  const itemId = optionalScalarString(record.item_id)?.trim() || undefined;
  const skuId = optionalScalarString(record.sku_id)?.trim() || undefined;
  const sellerSku = optionalRawString(record.seller_sku)?.trim() || undefined;
  if (!itemId && !skuId && !sellerSku) {
    throw new ProviderRequestError(
      400,
      "Each SKU entry requires at least one of item_id, sku_id, or seller_sku",
      undefined,
      "invalid_input",
    );
  }
  return { itemId, skuId, sellerSku };
}
function buildSellableStockXml(rawSkus: unknown): string {
  const skus = looseArray(rawSkus);
  if (skus.length === 0) {
    throw new ProviderRequestError(400, "skus must contain at least one SKU", undefined, "invalid_input");
  }
  const skuXmlList = skus.map((entry) => {
    const record = recordOrEmpty(entry);
    const { itemId, skuId, sellerSku } = requireSkuIdentity(record);
    const sellableQuantity = optionalNumberLike(record.sellable_quantity);
    const multiWarehouse = looseArray(record.multi_warehouse_inventories);
    if (sellableQuantity === undefined && multiWarehouse.length === 0) {
      throw new ProviderRequestError(
        400,
        "Each SKU requires sellable_quantity or multi_warehouse_inventories",
        undefined,
        "invalid_input",
      );
    }
    if (sellableQuantity !== undefined && multiWarehouse.length > 0) {
      throw new ProviderRequestError(
        400,
        "Provide either sellable_quantity or multi_warehouse_inventories for a SKU, not both",
        undefined,
        "invalid_input",
      );
    }
    const multiWarehouseXml = buildMultiWarehouseXml(multiWarehouse, "SellableQuantity", false);
    return `<Sku>${xmlTag("ItemId", itemId)}${xmlTag("SkuId", skuId)}${xmlTag("SellerSku", sellerSku)}${xmlTag("SellableQuantity", sellableQuantity)}${multiWarehouseXml}</Sku>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><Request><Product><Skus>${skuXmlList.join("")}</Skus></Product></Request>`;
}
function buildPriceQuantityXml(rawSkus: unknown): string {
  const skus = looseArray(rawSkus);
  if (skus.length === 0) {
    throw new ProviderRequestError(400, "skus must contain at least one SKU", undefined, "invalid_input");
  }
  const skuXmlList = skus.map((entry) => {
    const record = recordOrEmpty(entry);
    const { itemId, skuId, sellerSku } = requireSkuIdentity(record);
    const price = optionalNumberLike(record.price);
    const salePrice = optionalNumberLike(record.sale_price);
    const saleStartDate = optionalRawString(record.sale_start_date)?.trim() || undefined;
    const saleEndDate = optionalRawString(record.sale_end_date)?.trim() || undefined;
    const quantity = optionalNumberLike(record.quantity);
    const multiWarehouse = looseArray(record.multi_warehouse_inventories);
    if ((saleStartDate || saleEndDate) && salePrice === undefined) {
      throw new ProviderRequestError(
        400,
        "sale_price is required when sale_start_date or sale_end_date is provided",
        undefined,
        "invalid_input",
      );
    }
    if (price === undefined && salePrice === undefined && quantity === undefined && multiWarehouse.length === 0) {
      throw new ProviderRequestError(
        400,
        "Each SKU must update at least one of price, sale_price, quantity, or multi_warehouse_inventories",
        undefined,
        "invalid_input",
      );
    }
    const multiWarehouseXml = buildMultiWarehouseXml(multiWarehouse, "Quantity", true);
    return `<Sku>${xmlTag("ItemId", itemId)}${xmlTag("SkuId", skuId)}${xmlTag("SellerSku", sellerSku)}${xmlTag("Price", price)}${xmlTag("SalePrice", salePrice)}${xmlTag("SaleStartDate", saleStartDate)}${xmlTag("SaleEndDate", saleEndDate)}${xmlTag("Quantity", quantity)}${multiWarehouseXml}</Sku>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><Request><Product><Skus>${skuXmlList.join("")}</Skus></Product></Request>`;
}
function optionalScalarQuery(value: unknown): string | undefined {
  return optionalScalarString(value)?.trim() || undefined;
}
function optionalJsonArrayQuery(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  return JSON.stringify(value);
}
function withRequestId(payload: Record<string, unknown>, fields: Record<string, unknown>): Record<string, unknown> {
  return compactObject({
    request_id: optionalRawString(payload.request_id),
    ...fields,
  });
}
function hasAnyPackagedItem(result: Record<string, unknown>): boolean {
  const data = recordOrEmpty(result.data);
  const orders = looseArray(data.pack_order_list ?? result.pack_order_list);
  for (const order of orders) {
    const orderObj = recordOrEmpty(order);
    if (optionalScalarString(orderObj.package_id)) {
      return true;
    }
    for (const item of looseArray(orderObj.order_item_list)) {
      const itemObj = recordOrEmpty(item);
      if (optionalScalarString(itemObj.package_id)) {
        return true;
      }
    }
  }
  return false;
}
interface LazadaContext {
  accessToken: string;
  clientConfig: LazadaClient;
  providerMetadata?: Record<string, unknown>;
  fetcher: typeof fetch;
}
function prepareRequest(values: Record<string, unknown>, context: LazadaContext) {
  const fallbackCountry = resolveLazadaCountry(
    context.providerMetadata?.country,
    resolveLazadaCountry(context.clientConfig?.extra?.country, "SG"),
  );
  const country = resolveLazadaCountry(values.country, fallbackCountry);
  return {
    accessToken: context.accessToken,
    clientConfig: context.clientConfig,
    country,
    fetcher: context.fetcher,
  };
}
export const lazadaHandlers: Record<string, ProviderRuntimeHandler<LazadaContext>> = {
  get_seller: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/seller/get",
    });
    return withRequestId(payload, {
      seller: requiredResponseRecord(payload.data, "Lazada seller"),
    });
  },
  get_category_tree: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/category/tree/get",
      query: {
        language_code: optionalScalarQuery(values.language_code),
      },
    });
    return withRequestId(payload, {
      categories: looseArray(payload.data),
    });
  },
  get_category_attributes: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const primaryCategoryId = parsePositiveIntegerLiteral(values.primary_category_id, "primary_category_id");
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/category/attributes/get",
      query: {
        primary_category_id: primaryCategoryId,
        language_code: optionalScalarQuery(values.language_code),
      },
    });
    return withRequestId(payload, {
      attributes: looseArray(payload.data),
    });
  },
  list_products: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const filter = optionalScalarQuery(values.filter) ?? "all";
    const limit = optionalNumberLike(values.limit) ?? 20;
    const offset = optionalNumberLike(values.offset);
    const optionsFlag = optionalNumberLike(values.options);
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/products/get",
      query: {
        filter,
        search: optionalScalarQuery(values.search),
        created_after: optionalScalarQuery(values.created_after),
        created_before: optionalScalarQuery(values.created_before),
        update_after: optionalScalarQuery(values.update_after),
        update_before: optionalScalarQuery(values.update_before),
        offset: offset !== undefined ? String(offset) : undefined,
        limit: String(limit),
        options: optionsFlag !== undefined ? String(optionsFlag) : undefined,
        sku_seller_list: optionalJsonArrayQuery(values.sku_seller_list),
      },
    });
    const data = recordOrEmpty(payload.data);
    return withRequestId(payload, {
      total_products: optionalNumberLike(data.total_products),
      products: looseArray(data.products),
    });
  },
  get_product: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const itemId = optionalScalarQuery(values.item_id);
    const sellerSku = optionalScalarQuery(values.seller_sku);
    if (!itemId && !sellerSku) {
      throw new ProviderRequestError(400, "Either item_id or seller_sku is required", undefined, "invalid_input");
    }
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/product/item/get",
      query: {
        item_id: itemId,
        seller_sku: sellerSku,
      },
    });
    return withRequestId(payload, {
      product: requiredResponseRecord(payload.data, "Lazada product"),
    });
  },
  update_sellable_stock: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const xmlPayload = buildSellableStockXml(values.skus);
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "POST",
      apiPath: "/product/stock/sellable/update",
      form: { payload: xmlPayload },
    });
    return withRequestId(payload, {
      data: recordOrEmpty(payload.data),
    });
  },
  update_price_quantity: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const xmlPayload = buildPriceQuantityXml(values.skus);
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "POST",
      apiPath: "/product/price_quantity/update",
      form: { payload: xmlPayload },
    });
    return withRequestId(payload, {
      data: recordOrEmpty(payload.data),
    });
  },
  list_orders: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const createdAfter = optionalScalarQuery(values.created_after);
    const updateAfter = optionalScalarQuery(values.update_after);
    if (!createdAfter && !updateAfter) {
      throw new ProviderRequestError(
        400,
        "Either created_after or update_after is required",
        undefined,
        "invalid_input",
      );
    }
    const limit = optionalNumberLike(values.limit) ?? 20;
    const offset = optionalNumberLike(values.offset);
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/orders/get",
      query: {
        created_after: createdAfter,
        created_before: optionalScalarQuery(values.created_before),
        update_after: updateAfter,
        update_before: optionalScalarQuery(values.update_before),
        status: optionalScalarQuery(values.status),
        sort_by: optionalScalarQuery(values.sort_by),
        sort_direction: optionalScalarQuery(values.sort_direction),
        offset: offset !== undefined ? String(offset) : undefined,
        limit: String(limit),
      },
    });
    const data = recordOrEmpty(payload.data);
    return withRequestId(payload, {
      count: optionalNumberLike(data.count),
      count_total: optionalNumberLike(data.countTotal),
      orders: looseArray(data.orders),
    });
  },
  get_order: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const orderId = requiredInputString(values.order_id, "order_id");
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/order/get",
      query: { order_id: orderId },
    });
    return withRequestId(payload, {
      order: requiredResponseRecord(payload.data, "Lazada order"),
    });
  },
  get_order_items: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const orderId = requiredInputString(values.order_id, "order_id");
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/order/items/get",
      query: { order_id: orderId },
    });
    return withRequestId(payload, {
      order_items: looseArray(payload.data),
    });
  },
  get_multiple_order_items: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const orderIds = looseArray(values.order_ids).map((entry) => parseOrderIdValue(entry, "order_ids[]"));
    if (orderIds.length === 0) {
      throw new ProviderRequestError(400, "order_ids must not be empty", undefined, "invalid_input");
    }
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/orders/items/get",
      query: { order_ids: serializeLazadaJson(orderIds) },
    });
    return withRequestId(payload, {
      orders: looseArray(payload.data),
    });
  },
  get_shipment_providers: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const orders = looseArray(values.orders).map((entry) => {
      const record = recordOrEmpty(entry);
      const orderId = parseOrderIdValue(record.order_id, "orders[].order_id");
      const orderItemIds = looseArray(record.order_item_ids).map((itemId) =>
        parseOrderIdValue(itemId, "orders[].order_item_ids[]"),
      );
      if (orderItemIds.length === 0) {
        throw new ProviderRequestError(
          400,
          "orders[].order_item_ids must contain at least one item ID",
          undefined,
          "invalid_input",
        );
      }
      return { order_id: orderId, order_item_ids: orderItemIds };
    });
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "POST",
      apiPath: "/order/shipment/providers/get",
      form: {
        getShipmentProvidersReq: serializeLazadaJson({ orders }),
      },
    });
    return withRequestId(payload, {
      result: recordOrEmpty(payload.result ?? payload.data),
    });
  },
  pack_orders: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const packOrderList = looseArray(values.pack_order_list).map((entry) => {
      const record = recordOrEmpty(entry);
      const orderId = parseOrderIdValue(record.order_id, "pack_order_list[].order_id");
      const orderItemList = looseArray(record.order_item_list).map((itemId) =>
        parseOrderIdValue(itemId, "pack_order_list[].order_item_list[]"),
      );
      if (orderItemList.length === 0) {
        throw new ProviderRequestError(
          400,
          "pack_order_list[].order_item_list must contain at least one item ID",
          undefined,
          "invalid_input",
        );
      }
      return { order_id: orderId, order_item_list: orderItemList };
    });
    const deliveryType = optionalScalarQuery(values.delivery_type) ?? "dropship";
    const shippingAllocateType = requiredInputString(values.shipping_allocate_type, "shipping_allocate_type");
    const normalizedAllocateType = shippingAllocateType.toUpperCase();
    const shipmentProviderCode = optionalScalarQuery(values.shipment_provider_code);
    if (normalizedAllocateType === "NTFS" && !shipmentProviderCode) {
      throw new ProviderRequestError(
        400,
        "shipment_provider_code is required when shipping_allocate_type is NTFS",
        undefined,
        "invalid_input",
      );
    }
    const packReq = compactObject({
      pack_order_list: packOrderList,
      delivery_type: deliveryType,
      shipping_allocate_type: shippingAllocateType,
      shipment_provider_code:
        normalizedAllocateType === "TFS" || normalizedAllocateType === "DBS" ? undefined : shipmentProviderCode,
    });
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "POST",
      apiPath: "/order/fulfill/pack",
      form: { packReq: serializeLazadaJson(packReq) },
    });
    const result = recordOrEmpty(payload.result ?? payload.data);
    if (result.success === false && !hasAnyPackagedItem(result)) {
      const errorCode = optionalScalarString(result.error_code) ?? "pack_failed";
      const errorMsg =
        optionalRawString(result.error_msg) ?? optionalRawString(result.msg) ?? "Lazada pack request failed";
      const requestId = optionalRawString(payload.request_id);
      const detail = requestId
        ? `Lazada ${errorCode}: ${errorMsg} (request_id: ${requestId})`
        : `Lazada ${errorCode}: ${errorMsg}`;
      throw new ProviderRequestError(502, detail, undefined, "provider_error");
    }
    return withRequestId(payload, { result });
  },
  mark_packages_ready_to_ship: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const packageIds = looseArray(values.package_ids).map((entry) => requiredInputString(entry, "package_ids[]"));
    if (packageIds.length === 0) {
      throw new ProviderRequestError(400, "package_ids must not be empty", undefined, "invalid_input");
    }
    const readyToShipReq = {
      packages: packageIds.map((packageId) => ({ package_id: packageId })),
    };
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "POST",
      apiPath: "/order/package/rts",
      form: { readyToShipReq: JSON.stringify(readyToShipReq) },
    });
    return withRequestId(payload, {
      result: recordOrEmpty(payload.result ?? payload.data),
    });
  },
  get_package_documents: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const docType = requiredInputString(values.doc_type, "doc_type");
    const packageIds = looseArray(values.package_ids).map((entry) => requiredInputString(entry, "package_ids[]"));
    if (packageIds.length === 0) {
      throw new ProviderRequestError(400, "package_ids must not be empty", undefined, "invalid_input");
    }
    const printItemList = optionalBoolean(values.print_item_list);
    const getDocumentReq = compactObject({
      doc_type: docType,
      packages: packageIds.map((packageId) => ({ package_id: packageId })),
      print_item_list: printItemList,
    });
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "POST",
      apiPath: "/order/package/document/get",
      form: { getDocumentReq: JSON.stringify(getDocumentReq) },
    });
    return withRequestId(payload, {
      result: recordOrEmpty(payload.result ?? payload.data),
    });
  },
  get_order_trace: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const orderId = requiredInputString(values.order_id, "order_id");
    const ofcPackageIds = looseArray(values.ofc_package_id_list).map((entry) =>
      requiredInputString(entry, "ofc_package_id_list[]"),
    );
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/logistic/order/trace",
      query: {
        order_id: orderId,
        locale: optionalScalarQuery(values.locale),
        ofcPackageIdList: JSON.stringify(ofcPackageIds),
      },
    });
    return withRequestId(payload, {
      result: recordOrEmpty(payload.result ?? payload.data),
    });
  },
  list_reverse_orders: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const pageNo = optionalNumberLike(values.page_no) ?? 1;
    const pageSize = optionalNumberLike(values.page_size) ?? 20;
    const createdStart = optionalNumberLike(values.reverse_order_line_time_range_start);
    const createdEnd = optionalNumberLike(values.reverse_order_line_time_range_end);
    const modifiedStart = optionalNumberLike(values.reverse_order_line_modified_time_range_start);
    const modifiedEnd = optionalNumberLike(values.reverse_order_line_modified_time_range_end);
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/reverse/getreverseordersforseller",
      query: {
        page_no: String(pageNo),
        page_size: String(pageSize),
        trade_order_id: optionalScalarQuery(values.trade_order_id),
        reverse_order_id: optionalScalarQuery(values.reverse_order_id),
        return_to_type: optionalScalarQuery(values.return_to_type),
        request_type_list: optionalJsonArrayQuery(values.request_type_list),
        reverse_status_list: optionalJsonArrayQuery(values.reverse_status_list),
        ofc_status_list: optionalJsonArrayQuery(values.ofc_status_list),
        ReverseOrderLineTimeRangeStart: createdStart !== undefined ? String(createdStart) : undefined,
        ReverseOrderLineTimeRangeEnd: createdEnd !== undefined ? String(createdEnd) : undefined,
        ReverseOrderLineModifiedTimeRangeStart: modifiedStart !== undefined ? String(modifiedStart) : undefined,
        ReverseOrderLineModifiedTimeRangeEnd: modifiedEnd !== undefined ? String(modifiedEnd) : undefined,
      },
    });
    return withRequestId(payload, {
      result: recordOrEmpty(payload.result ?? payload.data),
    });
  },
  list_payout_statuses: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const createdAfter = requiredInputString(values.created_after, "created_after");
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/finance/payout/status/get",
      query: { created_after: createdAfter },
    });
    return withRequestId(payload, {
      statements: looseArray(payload.data),
    });
  },
  list_transaction_details: async (values, context) => {
    const baseRequest = prepareRequest(values, context);
    const startTime = requiredInputString(values.start_time, "start_time");
    const endTime = requiredInputString(values.end_time, "end_time");
    const limit = optionalNumberLike(values.limit);
    const offset = optionalNumberLike(values.offset);
    const payload = await requestLazadaApi({
      ...baseRequest,
      method: "GET",
      apiPath: "/finance/transaction/details/get",
      query: {
        start_time: startTime,
        end_time: endTime,
        trans_type: optionalScalarQuery(values.trans_type),
        trade_order_id: optionalScalarQuery(values.trade_order_id),
        trade_order_line_id: optionalScalarQuery(values.trade_order_line_id),
        offset: offset !== undefined ? String(offset) : undefined,
        limit: limit !== undefined ? String(limit) : undefined,
      },
    });
    return withRequestId(payload, {
      transactions: looseArray(payload.data),
    });
  },
};
export function readSigningClient(secret: Record<string, unknown> | undefined): LazadaClient {
  return {
    clientId: requiredInputString(secret?.clientId, "Lazada app key"),
    clientSecret: requiredInputString(secret?.clientSecret, "Lazada app secret"),
    extra: { country: optionalRawString(secret?.country) ?? "SG" },
  };
}
