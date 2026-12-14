import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "hyperliquid";

const userSchema = s.stringPattern("^0x[0-9a-fA-F]{40}$", {
  description:
    "The onchain address of a master account or sub-account, in 42-character hexadecimal format. An API wallet's address returns empty data.",
});
const dexSchema = s.nonWhitespaceString("The HIP-3 perp dex name, such as xyz. Omit it for the first perp dex.");
const timestampSchema = s.integer("Unix time in milliseconds.");
const sideSchema = s.stringEnum("The order side: B is a bid (buy) and A is an ask (sell).", ["A", "B"]);

const marginSummarySchema = s.looseRequiredObject("A perpetuals margin summary.", {
  accountValue: s.string("The account value as a decimal string."),
  totalNtlPos: s.string("The total notional value of open positions as a decimal string."),
  totalRawUsd: s.string("The raw collateral balance as a decimal string."),
  totalMarginUsed: s.string("The margin in use as a decimal string."),
});
const positionSchema = s.looseRequiredObject(
  "An open perpetual position.",
  {
    coin: s.string("The perpetual coin name, prefixed with the dex name for HIP-3 assets."),
    szi: s.string("The signed position size as a decimal string; negative means short."),
    leverage: s.looseRequiredObject(
      "The position leverage.",
      {
        type: s.stringEnum("The margin mode.", ["cross", "isolated"]),
        value: s.number("The leverage multiple."),
        rawUsd: s.string("The isolated margin as a decimal string."),
      },
      { optional: ["rawUsd"] },
    ),
    entryPx: s.nullable(s.string("The average entry price as a decimal string.")),
    positionValue: s.string("The position value as a decimal string."),
    unrealizedPnl: s.string("The unrealized profit and loss as a decimal string."),
    returnOnEquity: s.string("The return on equity as a decimal fraction string."),
    liquidationPx: s.nullable(
      s.string("The estimated liquidation price as a decimal string, or null when none applies."),
    ),
    marginUsed: s.string("The margin used by the position as a decimal string."),
    maxLeverage: s.number("The maximum leverage allowed for the coin."),
    cumFunding: s.looseRequiredObject("Cumulative funding paid by the position.", {
      allTime: s.string("Funding paid since the account first held the coin, as a decimal string."),
      sinceOpen: s.string("Funding paid since the position opened, as a decimal string."),
      sinceChange: s.string("Funding paid since the position size last changed, as a decimal string."),
    }),
  },
  { optional: ["cumFunding"] },
);
const perpetualsAccountSchema = s.looseRequiredObject(
  "The perpetuals account state for one perp dex. Amounts are in the dex's collateral token, which is USDC on the first perp dex.",
  {
    marginSummary: marginSummarySchema,
    crossMarginSummary: marginSummarySchema,
    crossMaintenanceMarginUsed: s.string("The cross maintenance margin in use as a decimal string."),
    withdrawable: s.string("The withdrawable collateral as a decimal string."),
    assetPositions: s.array(
      "The open perpetual positions.",
      s.looseRequiredObject("An open position entry.", {
        type: s.string("The position mode, such as oneWay."),
        position: positionSchema,
      }),
    ),
    time: timestampSchema,
  },
);
const spotAccountSchema = s.looseRequiredObject(
  "The spot token balances of the account.",
  {
    balances: s.array(
      "The spot token balances.",
      s.looseRequiredObject(
        "A spot token or HIP-4 outcome balance.",
        {
          coin: s.string("The token name, or a + prefixed name such as +1230 for a HIP-4 outcome."),
          token: s.integer("The token index. Outcome balances have none."),
          total: s.string("The total balance as a decimal string."),
          hold: s.string("The balance held by open orders or margin, as a decimal string."),
          entryNtl: s.string("The entry notional in USDC as a decimal string."),
        },
        { optional: ["token"] },
      ),
    ),
    tokenToAvailableAfterMaintenance: s.array(
      "Available balance after maintenance margin, as token index and decimal string pairs, for unified or portfolio margin accounts.",
      s.tuple([s.integer("The token index."), s.string("The available balance as a decimal string.")]),
    ),
  },
  { optional: ["tokenToAvailableAfterMaintenance"] },
);
const openOrderSchema = s.looseRequiredObject(
  "A resting order.",
  {
    coin: s.string(
      "The coin as Hyperliquid names it: a perpetual such as BTC (dex-prefixed for HIP-3), PURR/USDC or @{index} for a spot pair, or a HIP-4 outcome.",
    ),
    side: sideSchema,
    limitPx: s.string("The limit price as a decimal string."),
    sz: s.string("The remaining size as a decimal string."),
    origSz: s.string("The original size as a decimal string."),
    oid: s.integer("The order ID."),
    timestamp: timestampSchema,
    orderType: s.string("The order type, such as Limit, Stop Market, or Take Profit Limit."),
    tif: s.nullable(s.string("The time in force, such as Gtc, Ioc, or Alo, or null for trigger orders.")),
    reduceOnly: s.boolean("Whether the order can only reduce a position."),
    isTrigger: s.boolean("Whether the order is a trigger order."),
    triggerPx: s.string("The trigger price as a decimal string."),
    triggerCondition: s.string("The trigger condition, or N/A for orders without a trigger."),
    isPositionTpsl: s.boolean("Whether the order is a take-profit or stop-loss for the whole position."),
    children: s.array(
      "Take-profit or stop-loss orders attached to this order.",
      s.unknownObject("An attached order with the same fields as a resting order."),
    ),
    cloid: s.nullable(s.string("The client order ID, when one was set.")),
  },
  { optional: ["tif", "children", "cloid"] },
);
const fillSchema = s.looseRequiredObject(
  "A trade fill.",
  {
    coin: s.string(
      "The coin as Hyperliquid names it: a perpetual such as BTC (dex-prefixed for HIP-3), PURR/USDC or @{index} for a spot pair, or a HIP-4 outcome.",
    ),
    px: s.string("The fill price as a decimal string."),
    sz: s.string("The fill size as a decimal string."),
    side: sideSchema,
    time: timestampSchema,
    startPosition: s.string("The position size before the fill as a decimal string."),
    dir: s.string("The fill direction, such as Open Long, Close Short, Buy, or Sell."),
    closedPnl: s.string("The realized profit and loss as a decimal string."),
    hash: s.string("The transaction hash."),
    oid: s.integer("The order ID."),
    crossed: s.boolean("Whether the fill took liquidity."),
    fee: s.string("The total fee as a decimal string, including any builder fee; negative for a rebate."),
    feeToken: s.string("The token the fee was paid in."),
    tid: s.integer("The trade ID."),
    builderFee: s.string("The builder fee as a decimal string, present only when not zero."),
    cloid: s.nullable(s.string("The client order ID, when one was set.")),
    twapId: s.nullable(s.integer("The TWAP order ID, or null for fills outside a TWAP.")),
    liquidation: s.looseRequiredObject(
      "Liquidation details, present only for liquidation fills.",
      {
        liquidatedUser: s.string("The address that was liquidated."),
        markPx: s.string("The mark price at liquidation as a decimal string."),
        method: s.string("The liquidation method, such as market or backstop."),
      },
      { optional: ["liquidatedUser"] },
    ),
  },
  { optional: ["builderFee", "cloid", "twapId", "liquidation"] },
);

export const hyperliquidActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_account",
    operationType: "read",
    description:
      "Get a Hyperliquid account's perpetuals margin summary and open positions on one perp dex, plus its spot token balances, which are the same whichever dex is chosen.",
    inputSchema: s.object(
      "Input parameters for getting a Hyperliquid account.",
      { user: userSchema, dex: dexSchema },
      { optional: ["dex"] },
    ),
    outputSchema: s.requiredObject("The Hyperliquid account state.", {
      perpetuals: perpetualsAccountSchema,
      spot: spotAccountSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "get_open_orders",
    operationType: "read",
    description:
      "List a Hyperliquid account's resting orders on one perp dex with their order type, time in force, and trigger details. Spot orders are included only when dex is omitted.",
    inputSchema: s.object(
      "Input parameters for listing Hyperliquid open orders.",
      { user: userSchema, dex: dexSchema },
      { optional: ["dex"] },
    ),
    outputSchema: s.requiredObject("The account's open orders.", {
      orders: s.array("The resting orders.", openOrderSchema),
    }),
  }),
  defineProviderAction(service, {
    name: "get_fills",
    operationType: "read",
    description:
      "List a Hyperliquid account's trade fills: the most recent fills newest first, or with startTime, the fills in a time range oldest first. Each response holds at most 2000 fills and only the 10000 most recent fills are available; page a range by passing the last fill's time as the next startTime and skipping fills already seen, by tid, since the range start is inclusive.",
    inputSchema: s.object(
      "Input parameters for listing Hyperliquid fills.",
      {
        user: userSchema,
        startTime: s.nonNegativeInteger("The inclusive range start in Unix milliseconds."),
        endTime: s.nonNegativeInteger(
          "The inclusive range end in Unix milliseconds. Requires startTime; defaults to now.",
        ),
        aggregateByTime: s.boolean(
          "Whether to combine partial fills of one crossing order that matched several resting orders in the same block.",
        ),
      },
      { optional: ["startTime", "endTime", "aggregateByTime"], dependentRequired: { endTime: ["startTime"] } },
    ),
    outputSchema: s.requiredObject("The account's fills.", {
      fills: s.array("The trade fills.", fillSchema),
    }),
  }),
  defineProviderAction(service, {
    name: "get_mids",
    operationType: "read",
    description:
      "Get the current mid price of every Hyperliquid coin on one perp dex, keyed by coin name. Spot pairs are included only when dex is omitted.",
    inputSchema: s.object(
      "Input parameters for getting Hyperliquid mid prices.",
      { dex: dexSchema },
      { optional: ["dex"] },
    ),
    outputSchema: s.requiredObject("The current mid prices.", {
      mids: s.record("Mid prices as decimal strings, keyed by coin name.", s.string()),
    }),
  }),
];
