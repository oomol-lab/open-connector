import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
const assets = s.integer("The number of assets. Inferred from the input vector or matrix when omitted.", {
  minimum: 2,
});
const weights = (description: string) =>
  s.array(description, s.number("Asset weight as a fraction; 0.5 means 50%.", { minimum: 0, maximum: 1 }));
const covariance = s.array(
  "assetsCovarianceMatrix[i][j] is the covariance between asset i and asset j arithmetic returns.",
  s.array("One row of the square covariance matrix.", s.number("Covariance value."), {
    minItems: 2,
  }),
  { minItems: 2 },
);
const weightProperties = {
  minimumAssetsWeights: weights("minimumAssetsWeights[i] is the minimum weight of asset i."),
  maximumAssetsWeights: weights("maximumAssetsWeights[i] is the maximum weight of asset i."),
};
const riskConstraints = s.object("Optional minimum and maximum asset weights.", weightProperties, {
  optional: Object.keys(weightProperties),
});
const varianceProperties = {
  ...weightProperties,
  assetsGroups: s.array(
    "Groups of one-based asset indexes; mutually exclusive with assetsGroupsMatrix.",
    s.array("Indexes of the assets in one group.", s.integer("One-based asset index.", { minimum: 1 }), {
      minItems: 2,
      uniqueItems: true,
    }),
    { minItems: 1 },
  ),
  assetsGroupsMatrix: s.array(
    "assetsGroupsMatrix[k][i] is the weight of asset i in group k; mutually exclusive with assetsGroups.",
    s.array("One row of asset group weights.", s.number("Asset weight within the group."), {
      minItems: 2,
    }),
    { minItems: 1 },
  ),
  maximumAssetsGroupsWeights: s.array(
    "Maximum weight for each asset group; between 0 and 1 when assetsGroups is provided.",
    s.number("Maximum group weight."),
  ),
  minimumPortfolioExposure: s.number(
    "Minimum portfolio exposure, at most maximumPortfolioExposure. Upstream default is 1.",
    { minimum: 0, maximum: 1 },
  ),
  maximumPortfolioExposure: s.number(
    "Maximum portfolio exposure, at least minimumPortfolioExposure. Upstream default is 1.",
    { minimum: 0, maximum: 1 },
  ),
};
const varianceConstraints = s.object("Optional asset, group and portfolio exposure constraints.", varianceProperties, {
  optional: Object.keys(varianceProperties),
  not: { required: ["assetsGroups", "assetsGroupsMatrix"] },
});
const outputSchema = s.looseObject(
  "Computed portfolio weights, with additional upstream fields preserved.",
  {
    assetsWeights: weights("assetsWeights[i] is the weight of asset i as a fraction; 0.5 means 50%."),
  },
  { required: ["assetsWeights"] },
);
export const portfolioOptimizerActions: ActionDefinition[] = [
  defineProviderAction("portfolio_optimizer", {
    name: "equal_weighted",
    operationType: "read",
    description: "Compute equal portfolio weights for the requested number of assets.",
    requiredScopes: [],
    inputSchema: s.requiredObject("Equal-weighted portfolio input.", {
      assets: s.integer("The number of assets.", { minimum: 2 }),
    }),
    outputSchema,
  }),
  defineProviderAction("portfolio_optimizer", {
    name: "inverse_variance_weighted",
    operationType: "read",
    description: "Compute portfolio weights inversely proportional to asset variances.",
    requiredScopes: [],
    inputSchema: s.object(
      "Inverse variance-weighted portfolio input.",
      {
        assets,
        assetsVariances: s.array(
          "assetsVariances[i] is the variance of asset i.",
          s.number("Asset variance.", { minimum: 0 }),
          { minItems: 2 },
        ),
      },
      { optional: ["assets"] },
    ),
    outputSchema,
  }),
  defineProviderAction("portfolio_optimizer", {
    name: "inverse_volatility_weighted",
    operationType: "read",
    description: "Compute portfolio weights inversely proportional to asset volatilities.",
    requiredScopes: [],
    inputSchema: s.object(
      "Inverse volatility-weighted portfolio input.",
      {
        assets,
        assetsVolatilities: s.array(
          "assetsVolatilities[i] is the volatility of asset i.",
          s.number("Asset volatility.", { minimum: 0 }),
          { minItems: 2 },
        ),
      },
      { optional: ["assets"] },
    ),
    outputSchema,
  }),
  defineProviderAction("portfolio_optimizer", {
    name: "market_capitalization_weighted",
    operationType: "read",
    description: "Compute portfolio weights proportional to asset market capitalizations.",
    requiredScopes: [],
    inputSchema: s.object(
      "Market capitalization-weighted portfolio input.",
      {
        assets,
        assetsMarketCapitalizations: s.array(
          "assetsMarketCapitalizations[i] is the market capitalization of asset i.",
          s.number("Asset market capitalization in a consistent currency.", { minimum: 0 }),
          { minItems: 2 },
        ),
      },
      { optional: ["assets"] },
    ),
    outputSchema,
  }),
  defineProviderAction("portfolio_optimizer", {
    name: "equal_risk_contributions",
    operationType: "read",
    description: "Compute equal risk contribution portfolio weights with optional asset weight constraints.",
    requiredScopes: [],
    inputSchema: s.object(
      "Equal risk contribution portfolio input.",
      { assets, assetsCovarianceMatrix: covariance, constraints: riskConstraints },
      { optional: ["assets", "constraints"] },
    ),
    outputSchema,
  }),
  defineProviderAction("portfolio_optimizer", {
    name: "minimum_variance",
    operationType: "read",
    description: "Compute minimum variance portfolio weights with optional asset, group and exposure constraints.",
    requiredScopes: [],
    inputSchema: s.object(
      "Minimum variance portfolio input.",
      {
        assets,
        assetsCovarianceMatrix: covariance,
        assetsMeanReturns: s.array(
          "assetsMeanReturns[i] is the arithmetic expected return of asset i.",
          s.number("Arithmetic expected return."),
          { minItems: 1 },
        ),
        constraints: varianceConstraints,
      },
      { optional: ["assets", "assetsMeanReturns", "constraints"] },
    ),
    outputSchema,
  }),
];
