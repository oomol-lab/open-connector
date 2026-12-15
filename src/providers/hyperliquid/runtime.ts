import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import { objectArray, optionalBoolean, optionalInteger, optionalString } from "../../core/cast.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorTextBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const hyperliquidBaseUrl = "https://api.hyperliquid.xyz";
const infoUrl = `${hyperliquidBaseUrl}/info`;

/** One `/info` request body; `undefined` fields are left out of the JSON. */
interface InfoRequest {
  type: string;
  user?: string;
  dex?: string;
  startTime?: number;
  endTime?: number;
  aggregateByTime?: boolean;
}

export const hyperliquidActionHandlers: ProviderActionHandlers<
  "hyperliquid",
  ProviderRuntimeHandler<ProviderRequestContext>
> = {
  async get_account(input, context): Promise<unknown> {
    const user = requiredInputString(input.user, "user");
    const dex = optionalString(input.dex);
    const [perpetuals, spot] = await Promise.all([
      requestInfo({ type: "clearinghouseState", user, dex }, context),
      requestInfo({ type: "spotClearinghouseState", user }, context),
    ]);
    return {
      perpetuals: requiredResponseRecord(rejectUnknownDex(perpetuals, dex), "Hyperliquid perpetuals account"),
      spot: requiredResponseRecord(spot, "Hyperliquid spot account"),
    };
  },

  async get_open_orders(input, context): Promise<unknown> {
    const user = requiredInputString(input.user, "user");
    const dex = optionalString(input.dex);
    const orders = rejectUnknownDex(await requestInfo({ type: "frontendOpenOrders", user, dex }, context), dex);
    return { orders: objectArray(orders, "Hyperliquid open orders", providerResponseError) };
  },

  async get_fills(input, context): Promise<unknown> {
    const user = requiredInputString(input.user, "user");
    const startTime = optionalInteger(input.startTime);
    const endTime = optionalInteger(input.endTime);
    const aggregateByTime = optionalBoolean(input.aggregateByTime);
    if (startTime !== undefined && endTime !== undefined && endTime < startTime) {
      throw providerInputError("endTime must not be earlier than startTime.");
    }
    // Without a range Hyperliquid returns the most recent fills newest first;
    // the by-time request returns the range oldest first.
    const request: InfoRequest =
      startTime === undefined
        ? { type: "userFills", user, aggregateByTime }
        : { type: "userFillsByTime", user, startTime, endTime, aggregateByTime };
    return { fills: objectArray(await requestInfo(request, context), "Hyperliquid fills", providerResponseError) };
  },

  async get_mids(input, context): Promise<unknown> {
    const dex = optionalString(input.dex);
    const mids = rejectUnknownDex(await requestInfo({ type: "allMids", dex }, context), dex);
    return { mids: requiredResponseRecord(mids, "Hyperliquid mid prices") };
  },
};

async function requestInfo(body: InfoRequest, context: ProviderRequestContext): Promise<unknown> {
  return runProviderRequest({ label: "Hyperliquid", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(infoUrl, {
      method: "POST",
      headers: { "accept": "application/json", "content-type": "application/json", "user-agent": providerUserAgent },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      throw await readHyperliquidError(response, signal);
    }
    // An empty body stays undefined so only a literal JSON null reads as an unknown dex.
    return readProviderJsonBody(response, {
      emptyBody: undefined,
      invalidJsonMessage: "Hyperliquid returned invalid JSON.",
    });
  });
}

/** Map a failed Hyperliquid response the same way for actions and the proxy. */
export async function readHyperliquidError(response: Response, signal?: AbortSignal): Promise<ProviderRequestError> {
  // Hyperliquid answers a body it cannot read with 422 and a plain-text reason.
  const message = (await readProviderErrorTextBody(response, "Hyperliquid error response", signal)).trim();
  return new ProviderRequestError(
    response.status,
    message || `Hyperliquid request failed with HTTP ${response.status}.`,
    withRetryAfterSeconds(response),
    // No request carries a credential, so a 401 or 403 never means "reconnect".
    response.status === 401 || response.status === 403 ? "provider_error" : undefined,
  );
}

/**
 * Hyperliquid answers a request for a perp dex it does not know with HTTP 200
 * and a `null` body, so report that as the caller's input instead of a broken
 * response.
 */
function rejectUnknownDex(payload: unknown, dex: string | undefined): unknown {
  if (payload === null && dex !== undefined) {
    throw providerInputError(`Hyperliquid has no perp dex named ${dex}.`);
  }
  return payload;
}
