import type { TriggerConfigOption, TriggerConfigOptionsContext } from "../../triggers/common/configOptions.ts";
import type {
  IntegrationDefinition,
  IntegrationReconcileContext,
  IntegrationStateContext,
} from "../../triggers/common/integration.ts";
import type { ConnectorProxyRequest, ConnectorProxyResult } from "../../triggers/common/proxy.ts";
import type { JsonValue } from "../../triggers/common/types.ts";

import { sha256Hex } from "../../core/aws-sigv4.ts";
import {
  IntegrationConnectionError,
  PermanentIntegrationError,
  TransientIntegrationError,
} from "../../triggers/common/integration.ts";
import { isJsonObject } from "../../triggers/common/json.ts";
import { bytes, verifyHexHmac } from "../../triggers/signature.ts";
import { eventTypes, snapshot } from "./trigger-on-shop-event.definition.ts";
interface TikTokShopTriggerConfig {
  readonly shopCipher: string;
  readonly eventTypes: readonly string[];
}
interface RemoteWebhookRecord {
  readonly eventType: string;
  readonly address: string;
}
interface AuthorizedShopSummary {
  readonly id: string;
  readonly cipher: string;
  readonly name?: string;
  readonly region?: string;
}
const numericTypeToEventType: Readonly<Record<number, (typeof eventTypes)[number]>> = {
  1: "ORDER_STATUS_CHANGE",
  2: "REVERSE_STATUS_UPDATE",
  3: "RECIPIENT_ADDRESS_UPDATE",
  4: "PACKAGE_UPDATE",
  5: "PRODUCT_STATUS_CHANGE",
  6: "SELLER_DEAUTHORIZATION",
  7: "UPCOMING_AUTHORIZATION_EXPIRATION",
  11: "CANCELLATION_STATUS_CHANGE",
  12: "RETURN_STATUS_CHANGE",
  13: "NEW_CONVERSATION",
  14: "NEW_MESSAGE",
  15: "PRODUCT_INFORMATION_CHANGE",
  16: "PRODUCT_CREATION",
  18: "PRODUCT_CATEGORY_CHANGE",
  33: "NEW_MESSAGE_LISTENER",
  36: "INVOICE_STATUS_CHANGE",
  37: "PRODUCT_AUDIT_STATUS_CHANGE",
  64: "AFTERSALES_REQUEST_STATUS_UPDATE",
  65: "RMA_STATUS_UPDATE",
};
const eventTypeSet = new Set<string>(eventTypes);
const reconcileIntervalMs = 24 * 60 * 60 * 1000;
const maxWebhookAddressLength = 255;
const tikTokTransientCode = 36009003;
export const tiktokShopEvent: IntegrationDefinition = {
  callback: {
    headers: ["authorization"],
    query: [],
  },
  async configOptions(context: TriggerConfigOptionsContext): Promise<readonly TriggerConfigOption[]> {
    if (context.field !== "shop_cipher") {
      throw new PermanentIntegrationError(`Unknown TikTok Shop configuration field: ${context.field}.`);
    }
    const shops = await listAuthorizedShops(context);
    return shops.map((shop) => ({
      label: formatShopLabel(shop),
      value: shop.cipher,
    }));
  },
  initialState: { checkpoint: null, subscription: {} },
  async receive(context) {
    const appKey = nonEmptyString(context.connector.oauthClientConfig?.clientId);
    const appSecret = nonEmptyString(context.connector.oauthClientConfig?.clientSecret);
    if (!appKey || !appSecret) {
      return {
        body: "TikTok Shop webhook credentials are unavailable.",
        contentType: "text/plain",
        outcome: "respond",
        status: 503,
      };
    }
    const signature = context.header("authorization");
    if (!(await verifyHexHmac(appSecret, [bytes(appKey), context.rawBody], signature, "SHA-256"))) {
      return {
        body: "Invalid TikTok Shop webhook signature.",
        contentType: "text/plain",
        outcome: "respond",
        status: 401,
      };
    }
    const payload = context.payload;
    if (!isJsonObject(payload)) {
      return {
        body: "TikTok Shop webhook payload must be a JSON object.",
        contentType: "text/plain",
        outcome: "respond",
        status: 400,
      };
    }
    const type = typeof payload.type === "number" && Number.isInteger(payload.type) ? payload.type : undefined;
    const shopId = readShopId(payload.shop_id);
    const timestamp =
      typeof payload.timestamp === "number" && Number.isFinite(payload.timestamp) ? payload.timestamp : undefined;
    if (type === undefined || !shopId || timestamp === undefined) {
      return {
        body: "TikTok Shop webhook payload is missing required fields.",
        contentType: "text/plain",
        outcome: "respond",
        status: 400,
      };
    }
    if (payload.data !== undefined && payload.data !== null && !isJsonObject(payload.data)) {
      return {
        body: "TikTok Shop webhook data field must be a JSON object.",
        contentType: "text/plain",
        outcome: "respond",
        status: 400,
      };
    }
    const subscription = context.state?.subscription;
    const expectedShopId = isJsonObject(subscription) ? nonEmptyString(subscription.shopId) : undefined;
    if (!expectedShopId) {
      return {
        body: "TikTok Shop webhook shop binding is not ready.",
        contentType: "text/plain",
        outcome: "respond",
        status: 503,
      };
    }
    if (expectedShopId !== shopId) {
      return {
        outcome: "ignored",
        reason: `Webhook shop_id ${shopId} does not match subscribed shop ${expectedShopId}.`,
      };
    }
    const config = resolveConfig(context.config);
    const mappedEventType = numericTypeToEventType[type];
    if (!mappedEventType || !config.eventTypes.includes(mappedEventType)) {
      return {
        outcome: "ignored",
        reason: mappedEventType
          ? `TikTok Shop event type ${mappedEventType} is not subscribed.`
          : `TikTok Shop event type ${type} is unrecognized and not subscribed.`,
      };
    }
    const notificationId = nonEmptyString(payload.tts_notification_id);
    const dedupeKey = notificationId ?? `${type}:${shopId}:${timestamp}:${sha256Hex(context.rawBody).slice(0, 16)}`;
    const data: Readonly<Record<string, JsonValue>> = isJsonObject(payload.data) ? payload.data : {};
    return {
      dedupeKey,
      outcome: "event",
      outputs: {
        body: payload,
        data,
        eventType: mappedEventType,
        notificationId: notificationId ?? "",
        shopId,
        timestamp,
        type,
      },
    };
  },
  async reconcile(context) {
    const state = requireState(context.state);
    const config = resolveConfig(context.config);
    if (context.endpointUrl.length > maxWebhookAddressLength) {
      throw new PermanentIntegrationError(
        `TikTok Shop webhook callback URL exceeds the ${maxWebhookAddressLength}-character limit.`,
      );
    }
    const existingHooks = await listWebhooks(context, config.shopCipher);
    if (!context.active) {
      for (const hook of existingHooks) {
        if (hook.address === context.endpointUrl) {
          await deleteWebhook(context, config.shopCipher, hook.eventType);
        }
      }
      await state.saveSubscription({}, nextReconcileAt(context.now));
      return { outcome: "ready" };
    }
    const shops = await listAuthorizedShops(context);
    const matchedShop = shops.find((shop) => shop.cipher === config.shopCipher);
    if (!matchedShop || !matchedShop.id) {
      throw new PermanentIntegrationError("TikTok Shop authorized shop was not found for the selected shop_cipher.");
    }
    const existingAddressByType = new Map<string, string>();
    for (const hook of existingHooks) {
      existingAddressByType.set(hook.eventType, hook.address);
    }
    for (const eventType of config.eventTypes) {
      const existingAddress = existingAddressByType.get(eventType);
      if (existingAddress && existingAddress !== context.endpointUrl) {
        throw new PermanentIntegrationError(
          `TikTok Shop webhook ${eventType} is already registered to another callback address.`,
        );
      }
    }
    const missingTypes = config.eventTypes.filter(
      (eventType) => existingAddressByType.get(eventType) !== context.endpointUrl,
    );
    const staleTypes = existingHooks
      .filter((hook) => hook.address === context.endpointUrl && !config.eventTypes.includes(hook.eventType))
      .map((hook) => hook.eventType);
    const subscriptionState = {
      eventTypes: [...config.eventTypes],
      shopCipher: config.shopCipher,
      shopId: matchedShop.id,
    };
    await state.saveSubscription(subscriptionState, context.now);
    const created: string[] = [];
    try {
      for (const eventType of missingTypes) {
        await upsertWebhook(context, config.shopCipher, context.endpointUrl, eventType);
        created.push(eventType);
      }
    } catch (error) {
      for (const eventType of created) {
        try {
          await deleteWebhook(context, config.shopCipher, eventType);
        } catch {}
      }
      throw error;
    }
    for (const eventType of staleTypes) {
      await deleteWebhook(context, config.shopCipher, eventType);
    }
    await state.saveSubscription(subscriptionState, nextReconcileAt(context.now));
    return { outcome: "ready" };
  },
  snapshot,
};
function resolveConfig(value: Readonly<Record<string, JsonValue>>): TikTokShopTriggerConfig {
  const shopCipher = nonEmptyString(value.shop_cipher);
  if (!shopCipher) {
    throw new PermanentIntegrationError("TikTok Shop shop_cipher configuration is required.");
  }
  const rawEventTypes = Array.isArray(value.event_types) ? value.event_types : [];
  const normalizedEventTypes: string[] = [];
  const seen = new Set<string>();
  for (const item of rawEventTypes) {
    const eventType = nonEmptyString(item);
    if (!eventType || !eventTypeSet.has(eventType)) {
      throw new PermanentIntegrationError(`Unsupported TikTok Shop webhook event_type: ${String(item)}.`);
    }
    if (!seen.has(eventType)) {
      seen.add(eventType);
      normalizedEventTypes.push(eventType);
    }
  }
  if (normalizedEventTypes.length === 0) {
    throw new PermanentIntegrationError("Select at least one TikTok Shop webhook event_type.");
  }
  return {
    eventTypes: normalizedEventTypes,
    shopCipher,
  };
}
async function listAuthorizedShops(
  context: Pick<IntegrationReconcileContext, "connector" | "signal">,
): Promise<readonly AuthorizedShopSummary[]> {
  const data = await callTikTok(context, "list authorized shops", {
    endpoint: "/authorization/202309/shops",
    method: "GET",
  });
  const rawShops = Array.isArray(data.shops) ? data.shops : [];
  const shops: AuthorizedShopSummary[] = [];
  for (const item of rawShops) {
    if (!isJsonObject(item)) continue;
    const id = readShopId(item.id);
    const cipher = nonEmptyString(item.cipher);
    if (!id || !cipher) continue;
    shops.push({
      cipher,
      id,
      name: nonEmptyString(item.name),
      region: nonEmptyString(item.region),
    });
  }
  return shops;
}
async function listWebhooks(
  context: Pick<IntegrationReconcileContext, "connector" | "signal">,
  shopCipher: string,
): Promise<readonly RemoteWebhookRecord[]> {
  const data = await callTikTok(context, "list webhooks", {
    endpoint: "/event/202309/webhooks",
    method: "GET",
    query: { shop_cipher: shopCipher },
  });
  const rawHooks = Array.isArray(data.webhooks) ? data.webhooks : [];
  const hooks: RemoteWebhookRecord[] = [];
  for (const item of rawHooks) {
    if (!isJsonObject(item)) continue;
    const eventType = nonEmptyString(item.event_type);
    const address = nonEmptyString(item.address);
    if (!eventType || !address) continue;
    hooks.push({ address, eventType });
  }
  return hooks;
}
async function upsertWebhook(
  context: Pick<IntegrationReconcileContext, "connector" | "signal">,
  shopCipher: string,
  address: string,
  eventType: string,
): Promise<void> {
  await callTikTok(context, `subscribe webhook (${eventType})`, {
    body: { address, event_type: eventType },
    endpoint: "/event/202309/webhooks",
    method: "PUT",
    query: { shop_cipher: shopCipher },
  });
}
async function deleteWebhook(
  context: Pick<IntegrationReconcileContext, "connector" | "signal">,
  shopCipher: string,
  eventType: string,
): Promise<void> {
  await callTikTok(context, `delete webhook (${eventType})`, {
    body: { event_type: eventType },
    endpoint: "/event/202309/webhooks",
    method: "DELETE",
    query: { shop_cipher: shopCipher },
  });
}
async function callTikTok(
  context: Pick<IntegrationReconcileContext, "connector" | "signal">,
  operation: string,
  request: ConnectorProxyRequest,
): Promise<Readonly<Record<string, JsonValue>>> {
  let result: ConnectorProxyResult;
  try {
    result = await context.connector.execute(request, context.signal);
  } catch (cause) {
    if (cause instanceof IntegrationConnectionError) throw cause;
    throw new TransientIntegrationError(`TikTok Shop ${operation} request failed.`, { cause });
  }
  if (result.status === 401 || result.status === 403) {
    throw new IntegrationConnectionError(`TikTok Shop ${operation} rejected the Connection (HTTP ${result.status}).`);
  }
  const envelope = isJsonObject(result.data) ? result.data : undefined;
  const code = typeof envelope?.code === "number" ? envelope.code : undefined;
  const message = nonEmptyString(envelope?.message);
  if (result.status === 429 || result.status >= 500) {
    throw new TransientIntegrationError(`TikTok Shop ${operation} failed temporarily (HTTP ${result.status}).`);
  }
  if (result.status < 200 || result.status >= 300) {
    if (code === tikTokTransientCode) {
      throw new TransientIntegrationError(`TikTok Shop ${operation} was rate limited${message ? `: ${message}` : "."}`);
    }
    throw new PermanentIntegrationError(
      `TikTok Shop ${operation} rejected the request (HTTP ${result.status})${message ? `: ${message}` : "."}`,
    );
  }
  if (!envelope) {
    throw new TransientIntegrationError(`TikTok Shop ${operation} returned an invalid response.`);
  }
  if (typeof code === "number" && code !== 0) {
    if (code === tikTokTransientCode) {
      throw new TransientIntegrationError(
        `TikTok Shop ${operation} failed temporarily (code ${code})${message ? `: ${message}` : "."}`,
      );
    }
    throw new PermanentIntegrationError(
      `TikTok Shop ${operation} returned error code ${code}${message ? `: ${message}` : "."}`,
    );
  }
  return isJsonObject(envelope.data) ? envelope.data : {};
}
function formatShopLabel(shop: AuthorizedShopSummary): string {
  const base = shop.name ?? shop.id;
  return shop.region ? `${base} (${shop.region})` : base;
}
function readShopId(value: unknown): string | undefined {
  if (typeof value === "string") {
    return nonEmptyString(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}
function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
function requireState(value: IntegrationStateContext | undefined): IntegrationStateContext {
  if (!value) {
    throw new PermanentIntegrationError("TikTok Shop Integration state is missing.");
  }
  return value;
}
function nextReconcileAt(now: Date): Date {
  return new Date(now.getTime() + reconcileIntervalMs);
}
