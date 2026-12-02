import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
const shop = s.nonEmptyString("Shop cipher returned by list_authorized_shops. Select the intended shop explicitly.");
const pageSize = s.integer("Number of results per page. Defaults to 20.", {
  minimum: 1,
  maximum: 100,
  default: 20,
});
const pageToken = s.string("Opaque next_page_token from the previous response. Omit for the first page.");
const id = s.nonEmptyString("TikTok Shop resource ID.");
const locale = s.string("BCP-47 locale for category information. Defaults to the shop locale.");
const sortOrder = s.stringEnum("Sort direction. Defaults to DESC.", ["ASC", "DESC"]);
const aftersalesSortOrder = s.stringEnum("Sort direction. Defaults to ASC.", ["ASC", "DESC"]);
const aftersalesSortField = s.stringEnum("Sort field. Defaults to create_time.", ["create_time", "update_time"]);
const idempotencyKey = s.nonEmptyString("Unique idempotency key (up to 255 characters) for safe retries.", {
  maxLength: 255,
});
const listingPlatforms = s.array(
  "Listing platforms for migrated Tokopedia sellers.",
  s.stringEnum("Listing platform.", ["TOKOPEDIA", "TIKTOK_SHOP"]),
);
const productError = s.looseObject("Product operation error detail.", {
  code: s.integer("Upstream error code."),
  message: s.string("Upstream error message."),
  detail: s.looseObject("Structured error detail.", {}),
});
const aftersalesImages = s.array(
  "Supporting images provided by the seller.",
  s.object(
    "Supporting image uploaded to TikTok Shop.",
    {
      image_id: s.nonEmptyString("TikTok Shop image URI."),
      mime_type: s.nonEmptyString("Image MIME type."),
      height: s.integer("Image height in pixels."),
      width: s.integer("Image width in pixels."),
    },
    { required: ["image_id"] },
  ),
);
const product = s.looseObject("TikTok Shop product, including upstream SKU, inventory, pricing and audit fields.", {
  id: s.string("Product ID."),
  title: s.string("Product title."),
  status: s.string("Product status."),
});
const order = s.looseObject(
  "TikTok Shop order with payment, line items and fulfillment details. Buyer data may be masked by TikTok based on app category and market.",
  {
    id: s.string("Order ID."),
    status: s.string("Order status."),
  },
);
const pagination = {
  next_page_token: s.string("Cursor for the next page; absent or empty when no further page is available."),
  total_count: s.integer("Total number of matching records reported by TikTok Shop."),
};
const productFilters = {
  status: s.stringEnum("Product base-version status; does not select post-live drafts. Defaults to ALL.", [
    "ALL",
    "DRAFT",
    "PENDING",
    "FAILED",
    "ACTIVATE",
    "SELLER_DEACTIVATED",
    "PLATFORM_DEACTIVATED",
    "FREEZE",
    "DELETED",
  ]),
  seller_skus: s.array("Filter by seller SKU codes.", s.nonEmptyString("Seller SKU code.")),
  sku_ids: s.array("Filter by up to 10 SKU IDs.", id, { maxItems: 10 }),
  create_time_ge: s.integer("Inclusive creation time lower bound, in Unix seconds."),
  create_time_le: s.integer("Inclusive creation time upper bound, in Unix seconds."),
  update_time_ge: s.integer("Inclusive update time lower bound, in Unix seconds."),
  update_time_le: s.integer("Inclusive update time upper bound, in Unix seconds."),
  category_version: s.stringEnum("Category tree version: v2 for US, v1 for other markets. Omit to include both.", [
    "v1",
    "v2",
  ]),
  listing_quality_tiers: s.array(
    "Listing quality tiers; available for the US market.",
    s.stringEnum("Listing quality tier.", ["POOR", "FAIR", "GOOD", "EXCELLENT"]),
  ),
  listing_platforms: s.array(
    "Listing platforms for migrated Tokopedia sellers. Requires a status other than ALL; both values select products listed on both platforms.",
    s.stringEnum("Listing platform.", ["TOKOPEDIA", "TIKTOK_SHOP"]),
  ),
  audit_status: s.array(
    "TikTok Shop audit statuses of base versions or post-live edits.",
    s.stringEnum("Audit status.", ["AUDITING", "FAILED", "APPROVED"]),
  ),
  sns_filter: s.stringEnum("Subscribe and Save eligibility or configuration filter.", ["CONFIGURED", "ELIGIBLE"]),
  return_draft_version: s.boolean(
    "Return only draft versions. Supported with ALL, DRAFT, ACTIVATE, SELLER_DEACTIVATED or PLATFORM_DEACTIVATED status.",
  ),
  locale,
  include_live_quick_products: s.boolean("Include LIVE_QUICK products alongside normal products. Defaults to false."),
};
const orderFilters = {
  order_status: s.stringEnum("Filter by order status.", [
    "UNPAID",
    "ON_HOLD",
    "AWAITING_SHIPMENT",
    "PARTIALLY_SHIPPING",
    "AWAITING_COLLECTION",
    "IN_TRANSIT",
    "DELIVERED",
    "COMPLETED",
    "CANCELLED",
  ]),
  create_time_ge: s.integer("Inclusive creation time lower bound, in Unix seconds."),
  create_time_lt: s.integer("Exclusive creation time upper bound, in Unix seconds."),
  update_time_ge: s.integer(
    "Inclusive update time lower bound, in Unix seconds. Ongoing refreshes may return newer updates.",
  ),
  update_time_lt: s.integer(
    "Exclusive update time upper bound, in Unix seconds. Ongoing refreshes may return newer updates.",
  ),
  shipping_type: s.stringEnum("Delivery method; in-store pickup is available only in SEA markets.", [
    "TIKTOK",
    "SELLER",
    "TIKTOK_DIGITAL",
    "IN-STORE PICKUP",
  ]),
  buyer_user_id: s.nonEmptyString("Filter by buyer user ID."),
  is_buyer_request_cancel: s.boolean("Filter by whether the buyer requested cancellation."),
  warehouse_ids: s.array("Pickup or sales warehouse IDs; requires multi-warehouse support.", id, {
    maxItems: 100,
  }),
};
export const actions: ActionDefinition[] = [
  defineProviderAction("tiktok_shop", {
    name: "list_authorized_shops",
    operationType: "read",
    description:
      "List the seller's authorized TikTok Shop stores and their shop ciphers for subsequent product and order calls.",
    inputSchema: s.requiredObject("No input is required.", {}),
    outputSchema: s.looseObject(
      "Authorized shops.",
      {
        shops: s.array(
          "Shops authorized for this app.",
          s.looseObject("Authorized shop details.", {
            id,
            name: s.string("Shop name."),
            cipher: shop,
            region: s.string("Shop market code."),
            seller_type: s.string("Seller type."),
            code: s.string("Shop code."),
          }),
        ),
      },
      { required: ["shops"] },
    ),
    requiredScopes: ["seller.authorization.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "list_warehouses",
    operationType: "read",
    description: "List seller warehouses for an authorized shop, including warehouse IDs, types and status.",
    inputSchema: s.requiredObject("Shop for which to list warehouses.", {
      shop_cipher: shop,
    }),
    outputSchema: s.looseObject("Authorized warehouses.", {
      warehouses: s.array(
        "Seller warehouses.",
        s.looseObject("Warehouse details.", {
          id,
          entity_id: s.string("Warehouse entity ID."),
          name: s.string("Warehouse name."),
          type: s.string("Warehouse type."),
          effect_status: s.string("Warehouse effective status."),
          is_default: s.boolean("Whether this is the default warehouse."),
        }),
      ),
    }),
    requiredScopes: ["seller.logistics.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "list_warehouse_delivery_options",
    operationType: "read",
    description: "List delivery options available for a seller warehouse or assignable directly to a product.",
    inputSchema: s.object(
      "Warehouse delivery options query.",
      {
        shop_cipher: shop,
        warehouse_id: id,
        scope: s.stringEnum("Delivery option scope. Defaults to WAREHOUSE.", ["WAREHOUSE", "PRODUCT"]),
      },
      { required: ["shop_cipher", "warehouse_id"] },
    ),
    outputSchema: s.looseObject("Warehouse delivery options.", {
      delivery_options: s.array(
        "Available delivery options.",
        s.looseObject("Delivery option details.", {
          id,
          name: s.string("Delivery option name."),
          type: s.string("Delivery option type."),
          platform: s.array("Supported listing platforms.", s.string("Platform name.")),
        }),
      ),
    }),
    requiredScopes: ["seller.logistics.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "list_shipping_providers",
    operationType: "read",
    description: "List supported shipping providers and provider IDs for a warehouse delivery option.",
    inputSchema: s.object(
      "Shipping providers query for a delivery option.",
      {
        shop_cipher: shop,
        delivery_option_id: id,
        warehouse_region: s.nonEmptyString("Two-letter warehouse country or region code."),
        buyer_region: s.nonEmptyString("Two-letter buyer destination country or region code."),
      },
      { required: ["shop_cipher", "delivery_option_id"] },
    ),
    outputSchema: s.looseObject("Available shipping providers.", {
      shipping_providers: s.array(
        "Shipping providers supporting the delivery option.",
        s.looseObject("Shipping provider details.", {
          id,
          name: s.string("Shipping provider name."),
        }),
      ),
    }),
    requiredScopes: ["seller.logistics.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "search_products",
    operationType: "read",
    description:
      "Search TikTok Shop products using API 202502, with status, SKU, time, audit and listing filters. Use get_product for complete details.",
    inputSchema: s.object(
      "Product search and pagination.",
      { shop_cipher: shop, page_size: pageSize, page_token: pageToken, ...productFilters },
      { required: ["shop_cipher"] },
    ),
    outputSchema: s.looseObject(
      "Product search results.",
      { products: s.array("Matching products.", product), ...pagination },
      { required: ["products"] },
    ),
    requiredScopes: ["seller.product.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "get_product",
    operationType: "read",
    description:
      "Get a TikTok Shop product, including SKU inventory, prices and audit details. Select either the draft or under-review version when needed.",
    inputSchema: s.object(
      "Product and version to retrieve.",
      {
        shop_cipher: shop,
        product_id: id,
        locale,
        return_under_review_version: s.boolean(
          "Retrieve the version under review instead of the live snapshot. Mutually exclusive with return_draft_version.",
        ),
        return_draft_version: s.boolean(
          "Retrieve the draft version. Mutually exclusive with return_under_review_version; supported for DRAFT, ACTIVATE, SELLER_DEACTIVATED and PLATFORM_DEACTIVATED products.",
        ),
        query_options: s.array(
          "Additional product information to include.",
          s.stringEnum("Product query option.", ["GET_PRODUCT_DETAIL_URL"]),
        ),
      },
      {
        required: ["shop_cipher", "product_id"],
        not: { required: ["return_under_review_version", "return_draft_version"] },
      },
    ),
    outputSchema: s.requiredObject("Product details.", { product }),
    requiredScopes: ["seller.product.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "update_product_inventory",
    operationType: "write",
    description:
      "Update SKU warehouse inventory quantities for a TikTok Shop product, supporting INCREMENTAL and FULL warehouse modes.",
    inputSchema: s.object(
      "SKU warehouse inventory update.",
      {
        shop_cipher: shop,
        product_id: id,
        skus: s.array(
          "SKU inventory updates belonging to this product.",
          s.object(
            "Inventory update for one SKU.",
            {
              id,
              inventory: s.array(
                "Warehouse inventory entries for this SKU.",
                s.object(
                  "Warehouse stock quantity.",
                  {
                    warehouse_id: id,
                    quantity: s.integer("In-stock SKU quantity available for immediate shipping.", {
                      minimum: 0,
                    }),
                    backorder_quantity: s.integer("Backorder quantity converted to in-stock inventory when sold out.", {
                      minimum: 0,
                    }),
                    handling_time: s.integer("Estimated working days needed to ship a backorder.", {
                      minimum: 1,
                    }),
                  },
                  { required: ["quantity"] },
                ),
              ),
              unlink_warehouse_ids: s.array("Warehouse IDs to unlink from this SKU in INCREMENTAL mode.", id),
            },
            { required: ["id"] },
          ),
          { minItems: 1 },
        ),
        sku_warehouse_stock_update_mode: s.stringEnum(
          "Warehouse stock update mode: INCREMENTAL updates specified warehouses only; FULL replaces the warehouse list.",
          ["INCREMENTAL", "FULL"],
        ),
      },
      { required: ["shop_cipher", "product_id", "skus"] },
    ),
    outputSchema: s.looseObject("Inventory update result.", {
      errors: s.array("Per-SKU or per-warehouse errors when partial updates fail.", productError),
    }),
    requiredScopes: ["seller.product.modify"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "update_product_price",
    operationType: "write",
    description: "Update SKU prices for an active TikTok Shop product that is not locked in ongoing promotions.",
    inputSchema: s.object(
      "SKU price update for an active product.",
      {
        shop_cipher: shop,
        product_id: id,
        skus: s.array(
          "SKU price updates belonging to the same active product.",
          s.object(
            "Price update for one SKU.",
            {
              id,
              price: s.object(
                "SKU pricing information.",
                {
                  currency: s.nonEmptyString("ISO 4217 currency code for the shop market, such as SGD or USD."),
                  amount: s.nonEmptyString(
                    "Local display price for local sellers, or local pre-tax price for global sellers.",
                  ),
                  sale_price: s.nonEmptyString("Local display price shown on the product page for global sellers."),
                },
                { required: ["currency"] },
              ),
              list_price: s.requiredObject("Manufacturer suggested retail price (MSRP) for US listings.", {
                amount: s.nonEmptyString("List price amount."),
                currency: s.nonEmptyString("ISO 4217 currency code."),
              }),
              external_list_prices: s.array(
                "External ecommerce platform reference list prices.",
                s.requiredObject("External reference list price.", {
                  source: s.nonEmptyString("External price source identifier, such as SHOPIFY_COMPARE_AT_PRICE."),
                  amount: s.nonEmptyString("External list price amount."),
                  currency: s.nonEmptyString("ISO 4217 currency code."),
                }),
              ),
            },
            { required: ["id", "price"] },
          ),
          { minItems: 1 },
        ),
      },
      { required: ["shop_cipher", "product_id", "skus"] },
    ),
    outputSchema: s.looseObject("Price update result.", {}),
    requiredScopes: ["seller.product.modify"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "activate_products",
    operationType: "write",
    description: "Activate up to 20 deactivated TikTok Shop products to submit them for listing review.",
    inputSchema: s.object(
      "Products to activate.",
      {
        shop_cipher: shop,
        product_ids: s.array("Up to 20 product IDs to activate.", id, {
          minItems: 1,
          maxItems: 20,
        }),
        listing_platforms: listingPlatforms,
      },
      { required: ["shop_cipher", "product_ids"] },
    ),
    outputSchema: s.looseObject("Product activation result.", {
      errors: s.array("Per-product activation errors when partial failures occur.", productError),
    }),
    requiredScopes: ["seller.product.modify"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "deactivate_products",
    operationType: "destructive",
    description: "Deactivate up to 20 active TikTok Shop products and hide them from buyers.",
    inputSchema: s.object(
      "Products to deactivate.",
      {
        shop_cipher: shop,
        product_ids: s.array("Up to 20 product IDs to deactivate.", id, {
          minItems: 1,
          maxItems: 20,
        }),
        listing_platforms: listingPlatforms,
      },
      { required: ["shop_cipher", "product_ids"] },
    ),
    outputSchema: s.looseObject("Product deactivation result.", {
      errors: s.array("Per-product deactivation errors when partial failures occur.", productError),
    }),
    requiredScopes: ["seller.product.modify"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "partial_edit_product",
    operationType: "write",
    description:
      "Partially edit a TikTok Shop product using API 202509, updating only provided top-level fields such as title, description, images, attributes, package details or SKUs.",
    inputSchema: s.looseObject(
      "Product fields to partially edit. Omitted top-level fields remain unchanged; updated nested objects should include all fields to keep.",
      {
        shop_cipher: shop,
        product_id: id,
        title: s.nonEmptyString("Product title."),
        description: s.string("Product description in HTML format."),
        brand_id: id,
        category_version: s.stringEnum("Category tree version; pass v2 for US, EU and SEA markets including SG.", [
          "v1",
          "v2",
        ]),
        locale,
        save_mode: s.stringEnum("Save edits as a draft or submit directly for listing review. Defaults to LISTING.", [
          "AS_DRAFT",
          "LISTING",
        ]),
        main_images: s.array(
          "Main product gallery images uploaded to TikTok Shop.",
          s.requiredObject("Product main image.", {
            uri: s.nonEmptyString("TikTok Shop image URI."),
          }),
        ),
        package_weight: s.requiredObject("Packaged product weight.", {
          value: s.nonEmptyString("Positive package weight value."),
          unit: s.nonEmptyString("Weight unit such as KILOGRAM, GRAM or POUND."),
        }),
        package_dimensions: s.requiredObject("Packaged product dimensions.", {
          length: s.nonEmptyString("Package length."),
          width: s.nonEmptyString("Package width."),
          height: s.nonEmptyString("Package height."),
          unit: s.nonEmptyString("Dimension unit such as CENTIMETER or INCH."),
        }),
        product_attributes: s.array(
          "Product attributes for the assigned category.",
          s.looseObject(
            "Product attribute assignment.",
            {
              id,
              values: s.array(
                "Attribute values.",
                s.looseObject("Attribute value entry.", {
                  id: s.nonEmptyString("Built-in or existing value ID."),
                  name: s.nonEmptyString("Custom attribute value name."),
                }),
              ),
            },
            { required: ["id", "values"] },
          ),
        ),
        skus: s.array("SKUs to update or add.", s.looseObject("SKU update payload with TikTok Shop SKU fields.", {})),
        key_product_features: s.array(
          "Up to 5 key selling-point bullets.",
          s.nonEmptyString("Key product feature bullet."),
        ),
        search_terms: s.array("Up to 15 search keywords for product discovery.", s.nonEmptyString("Search term.")),
        is_cod_allowed: s.boolean("Whether Cash on Delivery is enabled in eligible markets."),
        external_product_id: s.nonEmptyString("External platform product identifier."),
        listing_platforms: listingPlatforms,
        size_chart: s.looseObject("Size chart image URI or template ID configuration.", {}),
        video: s.requiredObject("Product introduction video.", {
          id: s.nonEmptyString("Uploaded product video file ID."),
        }),
        certifications: s.array(
          "Category compliance certifications.",
          s.looseObject("Product certification payload.", {}),
        ),
        auto_translate_enabled: s.boolean("Whether to auto-translate product content in multi-language markets."),
      },
      { required: ["shop_cipher", "product_id"] },
    ),
    outputSchema: s.looseObject("Partial product edit result.", {
      product_id: s.string("Edited product ID."),
      audit: s.looseObject("Product audit status.", {
        status: s.string("Product audit status."),
      }),
      skus: s.array(
        "Updated SKU summaries.",
        s.looseObject("Updated SKU summary.", {
          id: s.string("SKU ID."),
          seller_sku: s.string("Seller SKU code."),
        }),
      ),
      warnings: s.array(
        "Upstream edit warnings.",
        s.looseObject("Edit warning.", {
          message: s.string("Warning message."),
        }),
      ),
    }),
    requiredScopes: ["seller.product.modify"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "search_orders",
    operationType: "read",
    description:
      "Search TikTok Shop orders by creation or update time, status, buyer and warehouse, with cursor pagination.",
    inputSchema: s.object(
      "Order search and pagination.",
      {
        shop_cipher: shop,
        page_size: pageSize,
        page_token: pageToken,
        sort_order: sortOrder,
        sort_field: s.stringEnum("Sort field. Defaults to create_time.", ["create_time", "update_time"]),
        ...orderFilters,
      },
      { required: ["shop_cipher"] },
    ),
    outputSchema: s.looseObject(
      "Order search results.",
      { orders: s.array("Matching orders.", order), ...pagination },
      { required: ["orders"] },
    ),
    requiredScopes: ["seller.order.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "get_orders",
    operationType: "read",
    description:
      "Get details of up to 50 TikTok Shop orders using API 202507, including payment, items and fulfillment information.",
    inputSchema: s.requiredObject("Orders to retrieve from one shop.", {
      shop_cipher: shop,
      ids: s.array("Order IDs to retrieve.", id, { minItems: 1, maxItems: 50 }),
    }),
    outputSchema: s.looseObject(
      "Order details.",
      { orders: s.array("Requested orders.", order) },
      { required: ["orders"] },
    ),
    requiredScopes: ["seller.order.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "get_order_price_detail",
    operationType: "read",
    description:
      "Get detailed price, voucher, shipping fee and tax breakdowns for a TikTok Shop order and its line items.",
    inputSchema: s.requiredObject("Order for which to retrieve detailed pricing.", {
      shop_cipher: shop,
      order_id: id,
    }),
    outputSchema: s.looseObject("Order pricing breakdown.", {
      currency: s.string("ISO 4217 currency code."),
      total: s.string("Total original price."),
      subtotal: s.string("Subtotal promotional price including tax."),
      line_items: s.array(
        "Line-item price breakdowns.",
        s.looseObject("Line-item pricing detail.", {
          id: s.string("Order line item ID."),
          total: s.string("Line-item original price."),
          payment: s.string("Buyer payment amount for the line item."),
        }),
      ),
    }),
    requiredScopes: ["seller.order.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "search_packages",
    operationType: "read",
    description:
      "Search TikTok Shop fulfillment packages by status and creation or update time, with cursor pagination.",
    inputSchema: s.object(
      "Package search and pagination.",
      {
        shop_cipher: shop,
        page_size: s.integer("Number of packages per page. Defaults to 20.", {
          minimum: 1,
          maximum: 50,
          default: 20,
        }),
        page_token: pageToken,
        sort_field: s.stringEnum("Sort field. Defaults to create_time.", [
          "create_time",
          "update_time",
          "order_pay_time",
        ]),
        sort_order: sortOrder,
        create_time_ge: s.integer("Inclusive creation time lower bound, in Unix seconds."),
        create_time_lt: s.integer("Exclusive creation time upper bound, in Unix seconds."),
        update_time_ge: s.integer("Inclusive update time lower bound, in Unix seconds."),
        update_time_lt: s.integer("Exclusive update time upper bound, in Unix seconds."),
        package_status: s.stringEnum("Filter by package status.", [
          "TO_FULFILL",
          "PROCESSING",
          "FULFILLING",
          "COMPLETED",
          "CANCELLED",
        ]),
      },
      { required: ["shop_cipher"] },
    ),
    outputSchema: s.looseObject("Package search results.", {
      packages: s.array(
        "Matching packages.",
        s.looseObject("Package summary.", {
          id: s.string("Package ID."),
          status: s.string("Package status."),
          tracking_number: s.string("Carrier tracking number."),
        }),
      ),
      ...pagination,
    }),
    requiredScopes: ["seller.fulfillment.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "get_package",
    operationType: "read",
    description:
      "Get details for a TikTok Shop package, including orders, delivery option, handover method and tracking number.",
    inputSchema: s.requiredObject("Package to retrieve.", {
      shop_cipher: shop,
      package_id: id,
    }),
    outputSchema: s.looseObject("Package details.", {
      package_id: s.string("Package ID."),
      orders: s.array(
        "Orders included in this package.",
        s.looseObject("Package order entry.", {
          id: s.string("Order ID."),
        }),
      ),
      tracking_number: s.string("Carrier tracking number."),
      shipping_provider_id: s.string("Shipping provider ID."),
      shipping_provider_name: s.string("Shipping provider name."),
      package_status: s.string("Package fulfillment status."),
    }),
    requiredScopes: ["seller.fulfillment.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "get_package_handover_time_slots",
    operationType: "read",
    description: "Get pickup and drop-off availability and selectable pickup time slots for a TikTok Shop package.",
    inputSchema: s.requiredObject("Package for which to retrieve handover options and pickup slots.", {
      shop_cipher: shop,
      package_id: id,
    }),
    outputSchema: s.looseObject("Package handover availability and pickup time slots.", {
      can_pickup: s.boolean("Whether door-to-door pickup is available."),
      can_drop_off: s.boolean("Whether drop-off is available."),
      can_van_collection: s.boolean("Whether van collection is available (UK only)."),
      drop_off_point_url: s.string("URL for locating drop-off points."),
      pickup_slots: s.array(
        "Available pickup time slots.",
        s.looseObject("Pickup time slot.", {
          start_time: s.integer("Slot start timestamp in Unix seconds."),
          end_time: s.integer("Slot end timestamp in Unix seconds."),
        }),
      ),
    }),
    requiredScopes: ["seller.fulfillment.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "ship_package",
    operationType: "write",
    description:
      "Arrange shipment for a TikTok Shop package using TikTok Shipping, Seller Shipping or In-store Pickup.",
    inputSchema: s.object(
      "Package shipment details.",
      {
        shop_cipher: shop,
        package_id: id,
        handover_method: s.stringEnum("Handover method for TikTok Shipping.", ["PICKUP", "DROP_OFF"]),
        pickup_slot: s.object(
          "Door-to-door pickup time slot.",
          {
            start_time: s.integer("Pickup slot start timestamp in Unix seconds."),
            end_time: s.integer("Pickup slot end timestamp in Unix seconds."),
          },
          { required: [] },
        ),
        self_shipment: s.requiredObject("Tracking details required for merchant self-shipping (SEND_BY_SELLER).", {
          tracking_number: s.nonEmptyString("Carrier tracking number."),
          shipping_provider_id: id,
        }),
      },
      { required: ["shop_cipher", "package_id"] },
    ),
    outputSchema: s.looseObject("Package shipment result.", {}),
    requiredScopes: ["seller.fulfillment.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "get_package_shipping_document",
    operationType: "read",
    description: "Get the downloadable shipping label or packing slip URL for a shipped TikTok Shop package.",
    inputSchema: s.object(
      "Shipping document request for a package.",
      {
        shop_cipher: shop,
        package_id: id,
        document_type: s.stringEnum("Shipping document type to generate.", [
          "SHIPPING_LABEL",
          "PACKING_SLIP",
          "SHIPPING_LABEL_AND_PACKING_SLIP",
          "SHIPPING_LABEL_PICTURE",
          "HAZMAT_LABEL",
          "INVOICE_LABEL",
        ]),
        document_size: s.stringEnum("PDF document size. Defaults to A6.", ["A6", "A5"]),
        document_format: s.stringEnum("Shipping document format. Defaults to PDF.", ["PDF", "ZPL"]),
        shipping_period: s.stringEnum("Shipping stage for cross-border 3PL/4PL labels. Defaults to DEFAULT.", [
          "DEFAULT",
          "LAST_MILE",
        ]),
      },
      { required: ["shop_cipher", "package_id", "document_type"] },
    ),
    outputSchema: s.looseObject("Package shipping document.", {
      doc_url: s.string("Temporary URL for downloading the shipping document."),
      tracking_number: s.string("Carrier tracking number."),
    }),
    requiredScopes: ["seller.fulfillment.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "get_order_tracking",
    operationType: "read",
    description: "Get logistics tracking milestones for a TikTok Shop order.",
    inputSchema: s.requiredObject("Order for which to retrieve logistics tracking.", {
      shop_cipher: shop,
      order_id: id,
    }),
    outputSchema: s.looseObject("Order tracking events.", {
      tracking: s.array(
        "Logistics tracking milestones.",
        s.looseObject("Tracking milestone.", {
          description: s.string("Tracking status description."),
          update_time_millis: s.integer("Milestone update timestamp in Unix milliseconds."),
        }),
      ),
    }),
    requiredScopes: ["seller.fulfillment.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "search_cancellations",
    operationType: "read",
    description: "Search TikTok Shop order cancellations using API 202602 by status, order, buyer or time window.",
    inputSchema: s.object(
      "Order cancellation search and pagination.",
      {
        shop_cipher: shop,
        page_size: s.integer("Number of cancellations per page. Defaults to 10.", {
          minimum: 1,
          maximum: 50,
          default: 10,
        }),
        page_token: pageToken,
        sort_field: aftersalesSortField,
        sort_order: aftersalesSortOrder,
        cancel_ids: s.array("Filter by cancellation IDs.", id),
        order_ids: s.array("Filter by TikTok Shop order IDs.", id),
        buyer_user_ids: s.array("Filter by buyer user IDs.", id),
        cancel_types: s.array(
          "Filter by cancellation types.",
          s.stringEnum("Cancellation type.", ["CANCEL", "BUYER_CANCEL"]),
        ),
        cancel_status: s.array(
          "Filter by cancellation statuses.",
          s.stringEnum("Cancellation status.", [
            "CANCELLATION_REQUEST_PENDING",
            "CANCELLATION_REQUEST_SUCCESS",
            "CANCELLATION_REQUEST_CANCEL",
            "CANCELLATION_REQUEST_COMPLETE",
          ]),
        ),
        create_time_ge: s.integer("Inclusive creation time lower bound, in Unix seconds."),
        create_time_lt: s.integer("Exclusive creation time upper bound, in Unix seconds."),
        update_time_ge: s.integer("Inclusive update time lower bound, in Unix seconds."),
        update_time_lt: s.integer("Exclusive update time upper bound, in Unix seconds."),
        locale,
      },
      { required: ["shop_cipher"] },
    ),
    outputSchema: s.looseObject("Cancellation search results.", {
      cancellations: s.array(
        "Matching order cancellations.",
        s.looseObject("Cancellation record.", {
          cancel_id: s.string("Cancellation request ID."),
          order_id: s.string("Order ID."),
          cancel_status: s.string("Cancellation status."),
        }),
      ),
      ...pagination,
    }),
    requiredScopes: ["seller.return_refund.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "approve_cancellation",
    operationType: "destructive",
    description: "Approve a pending buyer-initiated order cancellation request in TikTok Shop.",
    inputSchema: s.object(
      "Buyer cancellation request to approve.",
      {
        shop_cipher: shop,
        cancel_id: id,
        idempotency_key: idempotencyKey,
      },
      { required: ["shop_cipher", "cancel_id"] },
    ),
    outputSchema: s.looseObject("Cancellation approval result.", {}),
    requiredScopes: ["seller.return_refund.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "reject_cancellation",
    operationType: "write",
    description: "Reject a pending buyer-initiated order cancellation request using a valid reject reason key.",
    inputSchema: s.object(
      "Buyer cancellation request to reject.",
      {
        shop_cipher: shop,
        cancel_id: id,
        idempotency_key: idempotencyKey,
        reject_reason: s.nonEmptyString("Reject reason key from get_reject_reasons or decision eligibility."),
        comment: s.string("Seller explanation for rejecting the cancellation."),
        images: aftersalesImages,
      },
      { required: ["shop_cipher", "cancel_id", "reject_reason"] },
    ),
    outputSchema: s.looseObject("Cancellation rejection result.", {}),
    requiredScopes: ["seller.return_refund.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "search_returns",
    operationType: "read",
    description: "Search TikTok Shop return, refund and replacement requests using API 202602.",
    inputSchema: s.object(
      "Return request search and pagination.",
      {
        shop_cipher: shop,
        page_size: s.integer("Number of returns per page. Defaults to 10.", {
          minimum: 10,
          maximum: 50,
          default: 10,
        }),
        page_token: pageToken,
        sort_field: aftersalesSortField,
        sort_order: aftersalesSortOrder,
        return_ids: s.array("Filter by return IDs.", id),
        order_ids: s.array("Filter by TikTok Shop order IDs.", id),
        buyer_user_ids: s.array("Filter by buyer user IDs.", id),
        return_types: s.array(
          "Filter by return types.",
          s.stringEnum("Return type.", ["REFUND", "RETURN_AND_REFUND", "REPLACEMENT", "EXCHANGE"]),
        ),
        return_status: s.array(
          "Filter by return statuses.",
          s.stringEnum("Return status.", [
            "RETURN_OR_REFUND_REQUEST_PENDING",
            "REFUND_OR_RETURN_REQUEST_REJECT",
            "AWAITING_BUYER_SHIP",
            "BUYER_SHIPPED_ITEM",
            "REJECT_RECEIVE_PACKAGE",
            "RETURN_OR_REFUND_REQUEST_SUCCESS",
            "RETURN_OR_REFUND_REQUEST_CANCEL",
            "RETURN_OR_REFUND_REQUEST_COMPLETE",
            "REPLACEMENT_REQUEST_PENDING",
            "REPLACEMENT_REQUEST_REJECT",
            "REPLACEMENT_REQUEST_REFUND_SUCCESS",
            "REPLACEMENT_REQUEST_CANCEL",
            "REPLACEMENT_REQUEST_COMPLETE",
            "AWAITING_BUYER_RESPONSE",
            "EXCHANGE_REQUEST_PENDING",
            "EXCHANGE_REQUEST_REFUND_SUCCESS",
            "EXCHANGE_REQUEST_CANCEL",
            "EXCHANGE_REQUEST_COMPLETE",
          ]),
        ),
        seller_proposed_return_type: s.array(
          "Filter by seller-proposed return types.",
          s.stringEnum("Seller-proposed return type.", ["PARTIAL_REFUND"]),
        ),
        arbitration_status: s.array(
          "Filter by platform arbitration statuses.",
          s.stringEnum("Arbitration status.", ["IN_PROGRESS", "SUPPORT_BUYER", "SUPPORT_SELLER", "CLOSED"]),
        ),
        create_time_ge: s.integer("Inclusive creation time lower bound, in Unix seconds."),
        create_time_lt: s.integer("Exclusive creation time upper bound, in Unix seconds."),
        update_time_ge: s.integer("Inclusive update time lower bound, in Unix seconds."),
        update_time_lt: s.integer("Exclusive update time upper bound, in Unix seconds."),
        locale,
      },
      { required: ["shop_cipher"] },
    ),
    outputSchema: s.looseObject("Return search results.", {
      return_orders: s.array(
        "Matching return and refund requests.",
        s.looseObject("Return record.", {
          return_id: s.string("Return request ID."),
          order_id: s.string("Order ID."),
          return_type: s.string("Return type."),
          return_status: s.string("Return status."),
        }),
      ),
      ...pagination,
    }),
    requiredScopes: ["seller.return_refund.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "approve_return",
    operationType: "destructive",
    description: "Approve a buyer return, refund or replacement request, or offer a partial or returnless refund.",
    inputSchema: s.object(
      "Return or refund request to approve.",
      {
        shop_cipher: shop,
        return_id: id,
        idempotency_key: idempotencyKey,
        decision: s.stringEnum("Seller approval decision matching the return type and status.", [
          "APPROVE_REFUND",
          "APPROVE_RETURN",
          "APPROVE_RECEIVED_PACKAGE",
          "APPROVE_REPLACEMENT",
          "ISSUE_REPLACEMENT_REFUND",
          "OFFER_PARTIAL_REFUND",
          "DIRECT_REFUND",
        ]),
        buyer_keep_item: s.boolean("Issue a returnless full refund when decision is APPROVE_RETURN."),
        partial_refund: s.requiredObject("Partial refund amount required only when decision is OFFER_PARTIAL_REFUND.", {
          currency: s.nonEmptyString("Refund currency matching the return request."),
          amount: s.nonEmptyString("Partial refund amount."),
        }),
      },
      { required: ["shop_cipher", "return_id", "decision"] },
    ),
    outputSchema: s.looseObject("Return approval result.", {}),
    requiredScopes: ["seller.return_refund.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "reject_return",
    operationType: "write",
    description:
      "Reject a buyer return, refund or replacement request using API 202606, or offer a partial refund after receiving the package.",
    inputSchema: s.object(
      "Return or refund request to reject or counter with a partial refund.",
      {
        shop_cipher: shop,
        return_id: id,
        idempotency_key: idempotencyKey,
        decision: s.stringEnum("Seller rejection decision matching the return type and status.", [
          "REJECT_REFUND",
          "REJECT_RETURN",
          "REJECT_RECEIVED_PACKAGE",
          "REJECT_REPLACEMENT",
          "OFFER_PARTIAL_REFUND_AFTER_RECEIVING_PKG",
        ]),
        reject_reason: s.nonEmptyString("Reject reason key from get_reject_reasons or Get Review Decisions."),
        comment: s.string("Seller explanation for the rejection decision."),
        images: aftersalesImages,
        partial_refund_amount: s.requiredObject(
          "Partial refund details required when decision is OFFER_PARTIAL_REFUND_AFTER_RECEIVING_PKG.",
          {
            partial_refund_total: s.nonEmptyString("Partial refund amount greater than 0."),
            currency: s.nonEmptyString("Currency matching the return order currency."),
          },
        ),
      },
      { required: ["shop_cipher", "return_id", "decision", "reject_reason"] },
    ),
    outputSchema: s.looseObject("Return rejection result.", {}),
    requiredScopes: ["seller.return_refund.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "get_reject_reasons",
    operationType: "read",
    description:
      "Get the applicable reject reason keys and localized labels for a TikTok Shop return or cancellation request.",
    inputSchema: s.object(
      "Aftersales request for which to retrieve valid reject reasons.",
      {
        shop_cipher: shop,
        return_or_cancel_id: id,
        locale,
      },
      { required: ["shop_cipher", "return_or_cancel_id"] },
    ),
    outputSchema: s.looseObject("Applicable reject reasons.", {
      reasons: s.array(
        "Available reject reasons.",
        s.looseObject("Reject reason option.", {
          name: s.string("Reject reason key to submit in reject_cancellation or reject_return."),
          text: s.string("Localized reject reason text."),
        }),
      ),
    }),
    requiredScopes: ["seller.return_refund.basic"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "list_statements",
    operationType: "read",
    description: "List daily settlement statements generated for a TikTok Shop store by time range and payment status.",
    inputSchema: s.object(
      "Statement query and pagination.",
      {
        shop_cipher: shop,
        sort_field: s.stringEnum("Sort field. Defaults to statement_time.", ["statement_time"], {
          default: "statement_time",
        }),
        sort_order: aftersalesSortOrder,
        payment_status: s.stringEnum("Filter statements by payment status.", ["PAID", "FAILED", "PROCESSING"]),
        statement_time_ge: s.integer("Inclusive statement generation time lower bound, in Unix seconds."),
        statement_time_lt: s.integer("Exclusive statement generation time upper bound, in Unix seconds."),
        page_size: pageSize,
        page_token: pageToken,
      },
      { required: ["shop_cipher"] },
    ),
    outputSchema: s.looseObject("Shop settlement statements.", {
      statements: s.array(
        "Settlement statements.",
        s.looseObject("Statement summary.", {
          id: s.string("Statement ID."),
          statement_time: s.integer("Statement generation timestamp in Unix seconds."),
          settlement_amount: s.string("Settlement amount."),
          currency: s.string("ISO 4217 currency code."),
        }),
      ),
      next_page_token: pagination.next_page_token,
    }),
    requiredScopes: ["seller.finance.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "list_statement_transactions",
    operationType: "read",
    description:
      "List order, adjustment and reserve transactions inside a TikTok Shop settlement statement using API 202501.",
    inputSchema: s.object(
      "Statement transactions query and pagination.",
      {
        shop_cipher: shop,
        statement_id: id,
        sort_field: s.stringEnum("Sort field. Defaults to order_create_time.", ["order_create_time"], {
          default: "order_create_time",
        }),
        sort_order: aftersalesSortOrder,
        page_size: pageSize,
        page_token: pageToken,
      },
      { required: ["shop_cipher", "statement_id"] },
    ),
    outputSchema: s.looseObject("Statement transaction details.", {
      id: s.string("Statement ID."),
      status: s.string("Statement status."),
      currency: s.string("ISO 4217 currency code."),
      payable_amount: s.string("Final payable amount."),
      total_settlement_amount: s.string("Total settlement amount."),
      transactions: s.array(
        "Transactions included in this statement.",
        s.looseObject("Statement transaction item.", {
          id: s.string("Transaction ID."),
          type: s.string("Transaction type."),
          order_id: s.string("Order ID."),
          settlement_amount: s.string("Settlement amount."),
        }),
      ),
      ...pagination,
    }),
    requiredScopes: ["seller.finance.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "list_order_transactions",
    operationType: "read",
    description:
      "Get SKU-level revenue, fee, shipping, tax and settlement transactions for a TikTok Shop order using API 202501.",
    inputSchema: s.requiredObject("Order for which to retrieve settlement transactions.", {
      shop_cipher: shop,
      order_id: id,
    }),
    outputSchema: s.looseObject("Order settlement transactions.", {
      order_id: s.string("Order ID."),
      currency: s.string("ISO 4217 currency code."),
      revenue_amount: s.string("Order revenue amount."),
      settlement_amount: s.string("Order settlement amount."),
      sku_transactions: s.array(
        "SKU-level revenue, fee, shipping and refund breakdown.",
        s.looseObject("SKU transaction breakdown.", {
          sku_id: s.string("SKU ID."),
          settlement_amount: s.string("SKU settlement amount."),
        }),
      ),
    }),
    requiredScopes: ["seller.finance.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "list_unsettled_transactions",
    operationType: "read",
    description: "List unsettled order and adjustment transactions with estimated settlement amounts using API 202507.",
    inputSchema: s.object(
      "Unsettled transactions query and pagination.",
      {
        shop_cipher: shop,
        sort_field: s.stringEnum("Sort field. Defaults to order_create_time.", ["order_create_time"], {
          default: "order_create_time",
        }),
        sort_order: aftersalesSortOrder,
        search_time_ge: s.integer("Inclusive search time lower bound, in Unix seconds."),
        search_time_lt: s.integer("Exclusive search time upper bound, in Unix seconds."),
        page_size: pageSize,
        page_token: pageToken,
      },
      { required: ["shop_cipher"] },
    ),
    outputSchema: s.looseObject("Estimated unsettled transactions.", {
      transactions: s.array(
        "Unsettled order and adjustment transactions.",
        s.looseObject("Unsettled transaction entry.", {
          id: s.string("Transaction ID."),
          type: s.string("Transaction type."),
          order_id: s.string("Order ID."),
          est_settlement_amount: s.string("Estimated settlement amount."),
        }),
      ),
      ...pagination,
    }),
    requiredScopes: ["seller.finance.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "list_financial_withdrawals",
    operationType: "read",
    description: "List seller financial withdrawal, settlement and payout transactions by type and creation time.",
    inputSchema: s.object(
      "Seller financial withdrawal and settlement transaction query.",
      {
        shop_cipher: shop,
        types: s.array(
          "Transaction types to retrieve.",
          s.stringEnum("Financial transaction type.", [
            "WITHDRAW",
            "SETTLE",
            "TRANSFER",
            "REVERSE",
            "PAYMENT",
            "REFUND",
          ]),
          { minItems: 1 },
        ),
        create_time_ge: s.integer("Inclusive creation time lower bound, in Unix seconds."),
        create_time_lt: s.integer("Exclusive creation time upper bound, in Unix seconds."),
        page_size: pageSize,
        page_token: pageToken,
      },
      { required: ["shop_cipher", "types"] },
    ),
    outputSchema: s.looseObject("Seller financial transaction records.", {
      withdrawals: s.array(
        "Financial transaction records.",
        s.looseObject("Financial transaction record.", {
          id: s.string("Transaction ID."),
          type: s.string("Transaction type."),
          amount: s.string("Transaction amount."),
          currency: s.string("ISO 4217 currency code."),
          status: s.string("Transaction status."),
        }),
      ),
      ...pagination,
    }),
    requiredScopes: ["seller.finance.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "search_promotion_activities",
    operationType: "read",
    description:
      "Search TikTok Shop promotion activities such as discounts, flash sales, shipping discounts and bundle deals.",
    inputSchema: s.object(
      "Promotion activity search and pagination.",
      {
        shop_cipher: shop,
        status: s.stringEnum("Filter activities by status.", ["NOT_START", "ONGOING", "EXPIRED", "DEACTIVATED"]),
        activity_title: s.nonEmptyString("Exact activity title filter."),
        activity_type: s.stringEnum("Filter by promotion activity type.", [
          "FIXED_PRICE",
          "DIRECT_DISCOUNT",
          "FLASHSALE",
          "SHIPPING_DISCOUNT",
          "BUY_MORE_SAVE_MORE",
          "GIFT_WITH_PURCHASE",
          "BUY_X_GET_Y",
        ]),
        page_size: pageSize,
        page_token: pageToken,
      },
      { required: ["shop_cipher"] },
    ),
    outputSchema: s.looseObject("Promotion activity search results.", {
      activities: s.array(
        "Matching promotion activities.",
        s.looseObject("Promotion activity summary.", {
          id: s.string("Activity ID."),
          title: s.string("Activity title."),
          activity_type: s.string("Activity type."),
          status: s.string("Activity status."),
        }),
      ),
      ...pagination,
    }),
    requiredScopes: ["seller.promotion.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "get_promotion_activity",
    operationType: "read",
    description: "Get full details and included products for a TikTok Shop promotion activity.",
    inputSchema: s.requiredObject("Promotion activity to retrieve.", {
      shop_cipher: shop,
      activity_id: id,
    }),
    outputSchema: s.looseObject("Promotion activity details.", {
      activity_id: s.string("Activity ID."),
      title: s.string("Activity title."),
      status: s.string("Activity status."),
      activity_type: s.string("Activity type."),
    }),
    requiredScopes: ["seller.promotion.info"],
  }),
  defineProviderAction("tiktok_shop", {
    name: "deactivate_promotion_activity",
    operationType: "destructive",
    description: "Deactivate an ongoing or upcoming TikTok Shop promotion activity.",
    inputSchema: s.requiredObject("Promotion activity to deactivate.", {
      shop_cipher: shop,
      activity_id: id,
    }),
    outputSchema: s.looseObject("Deactivated promotion activity.", {
      activity_id: s.string("Activity ID."),
      title: s.string("Activity title."),
      status: s.string("Activity status."),
      update_time: s.integer("Deactivation timestamp in Unix seconds."),
    }),
    requiredScopes: ["seller.promotion.modify"],
  }),
];
