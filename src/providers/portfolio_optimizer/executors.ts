import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";

import { optionalRawString, optionalRecord } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  isAbortLikeError,
  ProviderRequestError,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
const baseUrl = "https://api.portfoliooptimizer.io/v1";
const headers = { "accept": "application/json", "content-type": "application/json" };
const routes: Record<
  string,
  {
    endpoint: string;
    vector?: string;
  }
> = {
  equal_weighted: { endpoint: "equal-weighted" },
  inverse_variance_weighted: { endpoint: "inverse-variance-weighted", vector: "assetsVariances" },
  inverse_volatility_weighted: {
    endpoint: "inverse-volatility-weighted",
    vector: "assetsVolatilities",
  },
  market_capitalization_weighted: {
    endpoint: "market-capitalization-weighted",
    vector: "assetsMarketCapitalizations",
  },
  equal_risk_contributions: {
    endpoint: "equal-risk-contributions",
    vector: "assetsCovarianceMatrix",
  },
  minimum_variance: { endpoint: "minimum-variance", vector: "assetsCovarianceMatrix" },
};
function validateDimensions(body: Record<string, unknown>, vector: unknown[]) {
  const count = body.assets as number;
  const invalid = (message: string) => {
    throw new ProviderRequestError(400, message, undefined, "invalid_input");
  };
  if (vector.length !== count) invalid("assets must match the input vector or matrix length");
  if (body.assetsCovarianceMatrix && vector.some((row) => !Array.isArray(row) || row.length !== count))
    invalid("assetsCovarianceMatrix must be square and match assets");
  if (Array.isArray(body.assetsMeanReturns) && body.assetsMeanReturns.length !== count)
    invalid("assetsMeanReturns must match assets");
  const constraints = optionalRecord(body.constraints);
  if (!constraints) return;
  for (const key of ["minimumAssetsWeights", "maximumAssetsWeights"]) {
    const values = constraints[key];
    if (Array.isArray(values) && values.length !== count) invalid(`${key} must match assets`);
  }
  const groups = constraints.assetsGroups as number[][] | undefined;
  const matrix = constraints.assetsGroupsMatrix as number[][] | undefined;
  if (groups?.some((group) => group.some((index) => index > count)))
    invalid("assetsGroups contains an index greater than assets");
  if (matrix?.some((row) => row.length !== count)) invalid("Each assetsGroupsMatrix row must match assets");
  const maximum = constraints.maximumAssetsGroupsWeights as number[] | undefined;
  if (maximum && (groups || matrix) && maximum.length !== (groups ?? matrix)!.length)
    invalid("maximumAssetsGroupsWeights must match the number of asset groups");
  if (groups && maximum?.some((weight) => weight < 0 || weight > 1))
    invalid("maximumAssetsGroupsWeights must be between 0 and 1 with assetsGroups");
}
async function requestPortfolioOptimizer(
  endpoint: string,
  body: Record<string, unknown>,
  apiKey: string,
  fetcher: typeof fetch,
) {
  return runProviderRequest({ label: "Portfolio Optimizer" }, async (signal) => {
    const response = await fetcher(`${baseUrl}/portfolios/optimization/${endpoint}`, {
      method: "POST",
      headers: { ...headers, "X-API-Key": apiKey },
      body: JSON.stringify(body),
      signal,
    });
    let raw: unknown;
    try {
      raw = await response.json();
    } catch (error) {
      if (isAbortLikeError(error)) throw error;
      throw new ProviderRequestError(
        response.ok ? 502 : response.status,
        `Portfolio Optimizer returned invalid JSON (HTTP ${response.status})`,
        undefined,
        "provider_error",
      );
    }
    if (!response.ok) {
      const message =
        optionalRawString(optionalRecord(raw)?.message) ??
        `Portfolio Optimizer request failed (HTTP ${response.status})`;
      throw new ProviderRequestError(
        response.status,
        message,
        undefined,
        response.status === 429 ? "rate_limited" : "provider_error",
      );
    }
    return requiredResponseRecord(raw, "Portfolio Optimizer");
  });
}
async function execute(actionName: string, body: Record<string, unknown>, apiKey: string, fetcher: typeof fetch) {
  const route = routes[actionName]!;
  if (route.vector) {
    const vector = body[route.vector] as unknown[];
    body.assets ??= vector.length;
    validateDimensions(body, vector);
  }
  return requestPortfolioOptimizer(route.endpoint, body, apiKey, fetcher);
}
export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher }) {
    await requestPortfolioOptimizer("equal-weighted", { assets: 2 }, input.apiKey, fetcher);
    return {
      profile: { displayName: "Portfolio Optimizer API Key" },
      grantedScopes: [],
      metadata: {
        apiBaseUrl: baseUrl,
        validationEndpoint: "/portfolios/optimization/equal-weighted",
      },
    };
  },
};
export const executors: ProviderExecutors = defineApiKeyProviderExecutors(
  "portfolio_optimizer",
  Object.fromEntries(
    Object.keys(routes).map((name) => [name, (input, { apiKey, fetcher }) => execute(name, input, apiKey, fetcher)]),
  ),
  { skipDnsValidation: true },
);
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "portfolio_optimizer",
  baseUrl: "https://api.portfoliooptimizer.io/v1",
  defaultHeaders: { "accept": "application/json", "content-type": "application/json" },
  auth: { type: "api_key_header", name: "X-API-Key" },
  skipDnsValidation: true,
});
