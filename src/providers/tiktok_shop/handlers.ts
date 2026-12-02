import type { TikTokShopClient } from "./runtime.ts";

import { compactObject } from "../../core/cast.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { requestApi } from "./runtime.ts";
interface ActionCallContext {
  accessToken: string;
  clientConfig: TikTokShopClient | undefined;
  fetcher: typeof fetch;
}
type ActionHandler = (values: Record<string, unknown>, ctx: ActionCallContext) => Promise<Record<string, unknown>>;
function omitKeys(values: Record<string, unknown>, excluded: readonly string[]): Record<string, unknown> {
  const excludedSet = new Set(excluded);
  return compactObject(Object.fromEntries(Object.entries(values).filter(([key]) => !excludedSet.has(key))));
}
function callApi(
  ctx: ActionCallContext,
  pathname: string,
  query: Record<string, unknown>,
  body?: Record<string, unknown>,
  method?: "GET" | "POST" | "PUT" | "DELETE",
  options?: {
    allowEmptyData?: boolean;
  },
) {
  return requestApi(ctx.accessToken, ctx.clientConfig, pathname, query, body, ctx.fetcher, method, options);
}
function encodeSegment(value: unknown) {
  return encodeURIComponent(String(value));
}
export const actionHandlers: Record<string, ActionHandler> = {
  list_authorized_shops: (_values, ctx) => callApi(ctx, "/authorization/202309/shops", {}),
  list_warehouses: (values, ctx) => callApi(ctx, "/logistics/202309/warehouses", { shop_cipher: values.shop_cipher }),
  list_warehouse_delivery_options: (values, ctx) =>
    callApi(ctx, `/logistics/202309/warehouses/${encodeSegment(values.warehouse_id)}/delivery_options`, {
      shop_cipher: values.shop_cipher,
      scope: values.scope,
    }),
  list_shipping_providers: (values, ctx) =>
    callApi(ctx, `/logistics/202309/delivery_options/${encodeSegment(values.delivery_option_id)}/shipping_providers`, {
      shop_cipher: values.shop_cipher,
      warehouse_region: values.warehouse_region,
      buyer_region: values.buyer_region,
    }),
  search_products: (values, ctx) => {
    const { shop_cipher, page_size, page_token, ...filters } = values;
    if (
      Array.isArray(filters.listing_platforms) &&
      filters.listing_platforms.length &&
      (!filters.status || filters.status === "ALL")
    ) {
      throw new ProviderRequestError(
        400,
        "listing_platforms requires an explicit product status other than ALL",
        undefined,
        "invalid_input",
      );
    }
    return callApi(
      ctx,
      "/product/202502/products/search",
      { shop_cipher, page_size: page_size ?? 20, page_token },
      compactObject(filters),
      "POST",
    );
  },
  get_product: async (values, ctx) => {
    const { shop_cipher, product_id, ...query } = values;
    const product = await callApi(ctx, `/product/202309/products/${encodeSegment(product_id)}`, {
      shop_cipher,
      ...query,
    });
    return { product };
  },
  update_product_inventory: (values, ctx) =>
    callApi(
      ctx,
      `/product/202309/products/${encodeSegment(values.product_id)}/inventory/update`,
      { shop_cipher: values.shop_cipher },
      compactObject({
        skus: values.skus,
        sku_warehouse_stock_update_mode: values.sku_warehouse_stock_update_mode,
      }),
      "POST",
      { allowEmptyData: true },
    ),
  update_product_price: (values, ctx) =>
    callApi(
      ctx,
      `/product/202309/products/${encodeSegment(values.product_id)}/prices/update`,
      { shop_cipher: values.shop_cipher },
      { skus: values.skus },
      "POST",
      { allowEmptyData: true },
    ),
  activate_products: (values, ctx) =>
    callApi(
      ctx,
      "/product/202309/products/activate",
      { shop_cipher: values.shop_cipher },
      compactObject({
        product_ids: values.product_ids,
        listing_platforms: values.listing_platforms,
      }),
      "POST",
      { allowEmptyData: true },
    ),
  deactivate_products: (values, ctx) =>
    callApi(
      ctx,
      "/product/202309/products/deactivate",
      { shop_cipher: values.shop_cipher },
      compactObject({
        product_ids: values.product_ids,
        listing_platforms: values.listing_platforms,
      }),
      "POST",
      { allowEmptyData: true },
    ),
  partial_edit_product: (values, ctx) =>
    callApi(
      ctx,
      `/product/202509/products/${encodeSegment(values.product_id)}/partial_edit`,
      { shop_cipher: values.shop_cipher },
      omitKeys(values, ["shop_cipher", "product_id"]),
      "POST",
    ),
  search_orders: (values, ctx) => {
    const { shop_cipher, page_size, page_token, sort_order, sort_field, ...filters } = values;
    return callApi(
      ctx,
      "/order/202309/orders/search",
      { shop_cipher, page_size: page_size ?? 20, page_token, sort_order, sort_field },
      compactObject(filters),
      "POST",
    );
  },
  get_orders: (values, ctx) =>
    callApi(ctx, "/order/202507/orders", { shop_cipher: values.shop_cipher, ids: values.ids }),
  get_order_price_detail: (values, ctx) =>
    callApi(ctx, `/order/202407/orders/${encodeSegment(values.order_id)}/price_detail`, {
      shop_cipher: values.shop_cipher,
    }),
  search_packages: (values, ctx) => {
    const { shop_cipher, page_size, page_token, sort_field, sort_order, ...filters } = values;
    return callApi(
      ctx,
      "/fulfillment/202309/packages/search",
      { shop_cipher, page_size: page_size ?? 20, page_token, sort_field, sort_order },
      compactObject(filters),
      "POST",
    );
  },
  get_package: (values, ctx) =>
    callApi(ctx, `/fulfillment/202309/packages/${encodeSegment(values.package_id)}`, {
      shop_cipher: values.shop_cipher,
    }),
  get_package_handover_time_slots: (values, ctx) =>
    callApi(ctx, `/fulfillment/202309/packages/${encodeSegment(values.package_id)}/handover_time_slots`, {
      shop_cipher: values.shop_cipher,
    }),
  ship_package: (values, ctx) =>
    callApi(
      ctx,
      `/fulfillment/202309/packages/${encodeSegment(values.package_id)}/ship`,
      { shop_cipher: values.shop_cipher },
      compactObject({
        handover_method: values.handover_method,
        pickup_slot: values.pickup_slot,
        self_shipment: values.self_shipment,
      }),
      "POST",
      { allowEmptyData: true },
    ),
  get_package_shipping_document: (values, ctx) =>
    callApi(ctx, `/fulfillment/202309/packages/${encodeSegment(values.package_id)}/shipping_documents`, {
      shop_cipher: values.shop_cipher,
      document_type: values.document_type,
      document_size: values.document_size,
      document_format: values.document_format,
      shipping_period: values.shipping_period,
    }),
  get_order_tracking: (values, ctx) =>
    callApi(ctx, `/fulfillment/202309/orders/${encodeSegment(values.order_id)}/tracking`, {
      shop_cipher: values.shop_cipher,
    }),
  search_cancellations: (values, ctx) => {
    const { shop_cipher, page_size, page_token, sort_field, sort_order, ...filters } = values;
    return callApi(
      ctx,
      "/return_refund/202602/cancellations/search",
      { shop_cipher, page_size: page_size ?? 10, page_token, sort_field, sort_order },
      compactObject(filters),
      "POST",
    );
  },
  approve_cancellation: (values, ctx) =>
    callApi(
      ctx,
      `/return_refund/202309/cancellations/${encodeSegment(values.cancel_id)}/approve`,
      { shop_cipher: values.shop_cipher, idempotency_key: values.idempotency_key },
      {},
      "POST",
      { allowEmptyData: true },
    ),
  reject_cancellation: (values, ctx) =>
    callApi(
      ctx,
      `/return_refund/202309/cancellations/${encodeSegment(values.cancel_id)}/reject`,
      { shop_cipher: values.shop_cipher, idempotency_key: values.idempotency_key },
      compactObject({
        reject_reason: values.reject_reason,
        comment: values.comment,
        images: values.images,
      }),
      "POST",
      { allowEmptyData: true },
    ),
  search_returns: (values, ctx) => {
    const { shop_cipher, page_size, page_token, sort_field, sort_order, ...filters } = values;
    return callApi(
      ctx,
      "/return_refund/202602/returns/search",
      { shop_cipher, page_size: page_size ?? 10, page_token, sort_field, sort_order },
      compactObject(filters),
      "POST",
    );
  },
  approve_return: (values, ctx) => {
    if (values.decision === "OFFER_PARTIAL_REFUND" && values.partial_refund === undefined) {
      throw new ProviderRequestError(
        400,
        "partial_refund is required when decision is OFFER_PARTIAL_REFUND",
        undefined,
        "invalid_input",
      );
    }
    if (values.decision !== "OFFER_PARTIAL_REFUND" && values.partial_refund !== undefined) {
      throw new ProviderRequestError(
        400,
        "partial_refund is only allowed when decision is OFFER_PARTIAL_REFUND",
        undefined,
        "invalid_input",
      );
    }
    return callApi(
      ctx,
      `/return_refund/202309/returns/${encodeSegment(values.return_id)}/approve`,
      { shop_cipher: values.shop_cipher, idempotency_key: values.idempotency_key },
      compactObject({
        decision: values.decision,
        buyer_keep_item: values.buyer_keep_item,
        partial_refund: values.partial_refund,
      }),
      "POST",
      { allowEmptyData: true },
    );
  },
  reject_return: (values, ctx) => {
    if (values.decision === "OFFER_PARTIAL_REFUND_AFTER_RECEIVING_PKG" && values.partial_refund_amount === undefined) {
      throw new ProviderRequestError(
        400,
        "partial_refund_amount is required when decision is OFFER_PARTIAL_REFUND_AFTER_RECEIVING_PKG",
        undefined,
        "invalid_input",
      );
    }
    return callApi(
      ctx,
      `/return_refund/202606/returns/${encodeSegment(values.return_id)}/reject`,
      { shop_cipher: values.shop_cipher, idempotency_key: values.idempotency_key },
      compactObject({
        decision: values.decision,
        reject_reason: values.reject_reason,
        comment: values.comment,
        images: values.images,
        partial_refund_amount: values.partial_refund_amount,
      }),
      "POST",
      { allowEmptyData: true },
    );
  },
  get_reject_reasons: (values, ctx) =>
    callApi(ctx, "/return_refund/202309/reject_reasons", {
      shop_cipher: values.shop_cipher,
      return_or_cancel_id: values.return_or_cancel_id,
      locale: values.locale,
    }),
  list_statements: (values, ctx) =>
    callApi(ctx, "/finance/202309/statements", {
      shop_cipher: values.shop_cipher,
      sort_field: values.sort_field ?? "statement_time",
      sort_order: values.sort_order,
      payment_status: values.payment_status,
      statement_time_ge: values.statement_time_ge,
      statement_time_lt: values.statement_time_lt,
      page_size: values.page_size ?? 20,
      page_token: values.page_token,
    }),
  list_statement_transactions: (values, ctx) =>
    callApi(ctx, `/finance/202501/statements/${encodeSegment(values.statement_id)}/statement_transactions`, {
      shop_cipher: values.shop_cipher,
      sort_field: values.sort_field ?? "order_create_time",
      sort_order: values.sort_order,
      page_size: values.page_size ?? 20,
      page_token: values.page_token,
    }),
  list_order_transactions: (values, ctx) =>
    callApi(ctx, `/finance/202501/orders/${encodeSegment(values.order_id)}/statement_transactions`, {
      shop_cipher: values.shop_cipher,
    }),
  list_unsettled_transactions: (values, ctx) =>
    callApi(ctx, "/finance/202507/orders/unsettled", {
      shop_cipher: values.shop_cipher,
      sort_field: values.sort_field ?? "order_create_time",
      sort_order: values.sort_order,
      search_time_ge: values.search_time_ge,
      search_time_lt: values.search_time_lt,
      page_size: values.page_size ?? 20,
      page_token: values.page_token,
    }),
  list_financial_withdrawals: (values, ctx) =>
    callApi(ctx, "/finance/202309/withdrawals", {
      shop_cipher: values.shop_cipher,
      types: values.types,
      create_time_ge: values.create_time_ge,
      create_time_lt: values.create_time_lt,
      page_size: values.page_size ?? 20,
      page_token: values.page_token,
    }),
  search_promotion_activities: (values, ctx) =>
    callApi(
      ctx,
      "/promotion/202309/activities/search",
      { shop_cipher: values.shop_cipher },
      compactObject({
        status: values.status,
        activity_title: values.activity_title,
        activity_type: values.activity_type,
        page_size: values.page_size ?? 20,
        page_token: values.page_token,
      }),
      "POST",
    ),
  get_promotion_activity: (values, ctx) =>
    callApi(ctx, `/promotion/202309/activities/${encodeSegment(values.activity_id)}`, {
      shop_cipher: values.shop_cipher,
    }),
  deactivate_promotion_activity: (values, ctx) =>
    callApi(
      ctx,
      `/promotion/202309/activities/${encodeSegment(values.activity_id)}/deactivate`,
      { shop_cipher: values.shop_cipher },
      {},
      "POST",
    ),
};
