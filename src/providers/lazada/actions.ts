import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { lazadaSupportedCountries } from "./countries.ts";
const countrySchema = s.stringEnum(
  "Lazada marketplace country code. Defaults to the connected seller country (or SG).",
  lazadaSupportedCountries,
);
const requestIdField = {
  request_id: s.string("Lazada Open Platform request ID for upstream troubleshooting."),
};
const limitField = (max: number, description: string) =>
  s.integer(description, { minimum: 1, maximum: max, default: 20 });
const offsetField = s.nonNegativeInteger("Zero-based offset of records to skip for pagination.");
const orderIdOutputSchema = { description: "Unique Lazada order ID.", type: ["string", "integer"] };
const orderNumberOutputSchema = { description: "Display order number.", type: ["string", "integer"] };
const orderItemIdOutputSchema = { description: "Unique order item ID.", type: ["string", "integer"] };
const multiWarehouseStockSchema = s.object(
  "Stock allocation for one warehouse.",
  {
    warehouse_code: s.nonEmptyString("Seller warehouse code."),
    sellable_quantity: s.nonNegativeInteger("Sellable inventory quantity for this warehouse."),
  },
  { required: ["warehouse_code", "sellable_quantity"] },
);
const sellableStockSkuSchema = s.requireAnyProperty(
  s.object(
    "A SKU whose sellable stock should be replaced.",
    {
      item_id: s.nonEmptyString("Lazada product item ID."),
      sku_id: s.nonEmptyString("Lazada SKU ID."),
      seller_sku: s.nonEmptyString("Seller-defined SKU code."),
      sellable_quantity: s.nonNegativeInteger("Replacement sellable stock quantity for single-warehouse sellers."),
      multi_warehouse_inventories: s.array(
        "Per-warehouse stock quantities for multi-warehouse sellers.",
        multiWarehouseStockSchema,
        { minItems: 1 },
      ),
    },
    {
      optional: ["item_id", "sku_id", "seller_sku", "sellable_quantity", "multi_warehouse_inventories"],
    },
  ),
  ["item_id", "sku_id", "seller_sku"],
);
const multiWarehousePriceQuantitySchema = s.object(
  "Price and stock allocation for one warehouse.",
  {
    warehouse_code: s.nonEmptyString("Seller warehouse code."),
    quantity: s.nonNegativeInteger("Replacement stock quantity for this warehouse."),
    price: s.number("Replacement retail price for this warehouse.", { exclusiveMinimum: 0 }),
  },
  { optional: ["quantity", "price"] },
);
const priceQuantitySkuSchema = s.requireAnyProperty(
  s.object(
    "A SKU whose price, promotional sale price, or stock should be updated.",
    {
      item_id: s.nonEmptyString("Lazada product item ID."),
      sku_id: s.nonEmptyString("Lazada SKU ID."),
      seller_sku: s.nonEmptyString("Seller-defined SKU code."),
      price: s.number("Standard retail price.", { exclusiveMinimum: 0 }),
      sale_price: s.number("Promotional sale price.", { exclusiveMinimum: 0 }),
      sale_start_date: s.nonEmptyString(
        "Promotional sale start time formatted as YYYY-MM-DD HH:MM:SS. Requires sale_price.",
      ),
      sale_end_date: s.nonEmptyString(
        "Promotional sale end time formatted as YYYY-MM-DD HH:MM:SS. Requires sale_price.",
      ),
      quantity: s.nonNegativeInteger("Replacement inventory quantity for single-warehouse sellers."),
      multi_warehouse_inventories: s.array(
        "Per-warehouse inventory and price updates for multi-warehouse sellers.",
        multiWarehousePriceQuantitySchema,
        { minItems: 1 },
      ),
    },
    {
      optional: [
        "item_id",
        "sku_id",
        "seller_sku",
        "price",
        "sale_price",
        "sale_start_date",
        "sale_end_date",
        "quantity",
        "multi_warehouse_inventories",
      ],
    },
  ),
  ["item_id", "sku_id", "seller_sku"],
);
export const lazadaActions: readonly ActionDefinition[] = [
  defineProviderAction("lazada", {
    name: "get_seller",
    operationType: "read",
    requiredScopes: [],
    description:
      "Get profile metadata for the connected Lazada seller, including seller ID, shop name, short code, location, and cross-border status.",
    inputSchema: s.object("Optional country gateway override.", { country: countrySchema }, { optional: ["country"] }),
    outputSchema: s.looseObject(
      "Lazada seller profile response.",
      {
        ...requestIdField,
        seller: s.looseObject("Authenticated Lazada seller profile.", {
          seller_id: s.integer("Unique Lazada seller ID."),
          short_code: s.string("Seller short code."),
          name: s.string("Display name of the store."),
          location: s.string("Seller country or region code."),
          cb: s.boolean("Whether the seller is a cross-border seller."),
        }),
      },
      { required: ["seller"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "get_category_tree",
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve the hierarchical Lazada product category tree for a marketplace.",
    inputSchema: s.object(
      "Language and marketplace gateway options.",
      {
        country: countrySchema,
        language_code: s.nonEmptyString(
          "Language code for category names (for example en_US, en_SG, ms_MY, th_TH, id_ID, vi_VN, fil_PH). Defaults to en_US.",
        ),
      },
      { optional: ["country", "language_code"] },
    ),
    outputSchema: s.looseObject(
      "Lazada category tree response.",
      {
        ...requestIdField,
        categories: s.array(
          "Top-level product categories and nested children.",
          s.looseObject("A Lazada product category node.", {
            category_id: s.integer("Lazada category ID."),
            name: s.string("Category display name."),
            leaf: s.boolean("Whether this category is a leaf category."),
          }),
        ),
      },
      { required: ["categories"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "get_category_attributes",
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve required and optional product attributes for a Lazada leaf category.",
    inputSchema: s.object(
      "Target category ID and display language.",
      {
        country: countrySchema,
        primary_category_id: s.anyOf("Leaf category ID obtained from get_category_tree (integer or numeric string).", [
          s.positiveInteger("Numeric leaf category ID."),
          s.nonEmptyString("Numeric leaf category ID as a string."),
        ]),
        language_code: s.nonEmptyString("Language code for attribute labels and options (for example en_US or en_SG)."),
      },
      { optional: ["country", "language_code"] },
    ),
    outputSchema: s.looseObject(
      "Category attribute definitions response.",
      {
        ...requestIdField,
        attributes: s.array(
          "Attribute definitions for the requested category.",
          s.looseObject("A Lazada category attribute definition.", {
            name: s.string("Attribute field name."),
            label: s.string("Localized attribute label."),
            is_mandatory: s.integer("Whether the attribute is mandatory (1) or optional (0)."),
            input_type: s.string("Expected attribute input control type."),
          }),
        ),
      },
      { required: ["attributes"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "list_products",
    operationType: "read",
    requiredScopes: [],
    description:
      "List products in the connected Lazada store with status, keyword, SKU, update time, and pagination filters.",
    inputSchema: s.object(
      "Product list filters and pagination parameters.",
      {
        country: countrySchema,
        filter: s.stringEnum(
          "Product status filter. Defaults to all.",
          ["all", "live", "inactive", "deleted", "pending", "rejected", "sold-out", "image-missing"],
          { default: "all" },
        ),
        search: s.nonEmptyString("Keyword matching product title or Seller SKU."),
        created_after: s.nonEmptyString(
          "ISO 8601 lower bound for product creation time (for example 2026-01-01T00:00:00+08:00).",
        ),
        created_before: s.nonEmptyString("ISO 8601 upper bound for product creation time."),
        update_after: s.nonEmptyString("ISO 8601 lower bound for product update time."),
        update_before: s.nonEmptyString("ISO 8601 upper bound for product update time."),
        sku_seller_list: s.stringArray("Filter by up to 100 exact Seller SKU values.", {
          minItems: 1,
          maxItems: 100,
          uniqueItems: true,
          itemDescription: "A Seller SKU code.",
        }),
        options: s.integer("Set to 1 to include detailed warehouse and reserved stock breakdown."),
        offset: offsetField,
        limit: limitField(50, "Maximum number of products to return (1 to 50). Defaults to 20."),
      },
      {
        optional: [
          "country",
          "filter",
          "search",
          "created_after",
          "created_before",
          "update_after",
          "update_before",
          "sku_seller_list",
          "options",
          "offset",
          "limit",
        ],
      },
    ),
    outputSchema: s.looseObject(
      "Product list response.",
      {
        ...requestIdField,
        total_products: s.integer("Total number of products matching the query."),
        products: s.array(
          "Products returned on this page.",
          s.looseObject("A Lazada product with attributes and SKUs.", {
            item_id: s.integer("Lazada product item ID."),
            primary_category: s.integer("Primary category ID."),
            status: s.string("Product status."),
          }),
        ),
      },
      { required: ["products"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "get_product",
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve detailed information and child SKUs for a single Lazada product by item_id or seller_sku.",
    inputSchema: s.requireAnyProperty(
      s.object(
        "Product identifier lookup parameters. Provide at least one of item_id or seller_sku.",
        {
          country: countrySchema,
          item_id: s.nonEmptyString("Lazada product item ID."),
          seller_sku: s.nonEmptyString("Seller SKU belonging to the product."),
        },
        { optional: ["country", "item_id", "seller_sku"] },
      ),
      ["item_id", "seller_sku"],
    ),
    outputSchema: s.looseObject(
      "Single product detail response.",
      {
        ...requestIdField,
        product: s.looseObject("Detailed Lazada product and SKU information.", {
          item_id: s.integer("Lazada product item ID."),
          primary_category: s.integer("Primary category ID."),
          status: s.string("Product status."),
        }),
      },
      { required: ["product"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "update_sellable_stock",
    operationType: "write",
    requiredScopes: [],
    description:
      "Override sellable inventory quantities for up to 50 Lazada SKUs (single-warehouse or multi-warehouse). Batch sizes up to 20 are recommended.",
    inputSchema: s.object(
      "SKUs and replacement sellable stock quantities.",
      {
        country: countrySchema,
        skus: s.array("SKUs to update (1 to 50 items).", sellableStockSkuSchema, {
          minItems: 1,
          maxItems: 50,
        }),
      },
      { optional: ["country"] },
    ),
    outputSchema: s.looseObject(
      "Sellable stock update response.",
      {
        ...requestIdField,
        data: s.looseObject("Upstream result payload returned by Lazada.", {}),
      },
      { required: ["data"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "update_price_quantity",
    operationType: "write",
    requiredScopes: [],
    description:
      "Update retail price, promotional sale price, promotional window, and stock quantity for up to 50 Lazada SKUs.",
    inputSchema: s.object(
      "SKUs and replacement price or quantity values.",
      {
        country: countrySchema,
        skus: s.array("SKUs to update (1 to 50 items).", priceQuantitySkuSchema, {
          minItems: 1,
          maxItems: 50,
        }),
      },
      { optional: ["country"] },
    ),
    outputSchema: s.looseObject(
      "Price and quantity update response.",
      {
        ...requestIdField,
        data: s.looseObject("Upstream result payload returned by Lazada.", {}),
      },
      { required: ["data"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "list_orders",
    operationType: "read",
    requiredScopes: [],
    description:
      "List orders in the connected Lazada store. Requires at least one of created_after or update_after. Buyer fields may be masked unless the app has Data Unmask privileges.",
    inputSchema: s.requireAnyProperty(
      s.object(
        "Order search filters and pagination parameters.",
        {
          country: countrySchema,
          created_after: s.nonEmptyString(
            "ISO 8601 lower bound for order creation time (for example 2026-05-01T00:00:00+08:00).",
          ),
          created_before: s.nonEmptyString("ISO 8601 upper bound for order creation time."),
          update_after: s.nonEmptyString("ISO 8601 lower bound for order update time."),
          update_before: s.nonEmptyString("ISO 8601 upper bound for order update time."),
          status: s.stringEnum("Order status filter.", [
            "all",
            "unpaid",
            "pending",
            "canceled",
            "ready_to_ship",
            "delivered",
            "returned",
            "shipped",
            "failed",
            "topack",
            "toship",
            "shipping",
            "lost",
          ]),
          sort_by: s.stringEnum("Order field used for sorting.", ["created_at", "updated_at"]),
          sort_direction: s.stringEnum("Sort direction.", ["ASC", "DESC"]),
          offset: offsetField,
          limit: limitField(100, "Maximum number of orders to return (1 to 100). Defaults to 20."),
        },
        {
          optional: [
            "country",
            "created_after",
            "created_before",
            "update_after",
            "update_before",
            "status",
            "sort_by",
            "sort_direction",
            "offset",
            "limit",
          ],
        },
      ),
      ["created_after", "update_after"],
    ),
    outputSchema: s.looseObject(
      "Order list response.",
      {
        ...requestIdField,
        count: s.integer("Number of orders returned in this response."),
        count_total: s.integer("Total number of matching orders."),
        orders: s.array(
          "Orders matching the query.",
          s.looseObject("A Lazada order summary.", {
            order_id: orderIdOutputSchema,
            order_number: orderNumberOutputSchema,
            price: s.string("Order item subtotal price."),
            created_at: s.string("Order creation timestamp."),
            updated_at: s.string("Order last-updated timestamp."),
          }),
        ),
      },
      { required: ["orders"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "get_order",
    operationType: "read",
    requiredScopes: [],
    description:
      "Retrieve details for a single Lazada order by order_id. Buyer fields may be masked unless Data Unmask privileges are approved.",
    inputSchema: s.object(
      "Target order ID.",
      {
        country: countrySchema,
        order_id: s.nonEmptyString("Unique Lazada order ID."),
      },
      { optional: ["country"] },
    ),
    outputSchema: s.looseObject(
      "Single order detail response.",
      {
        ...requestIdField,
        order: s.looseObject("Detailed Lazada order record.", {
          order_id: orderIdOutputSchema,
          order_number: orderNumberOutputSchema,
          price: s.string("Order item subtotal price."),
        }),
      },
      { required: ["order"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "get_order_items",
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve all line items belonging to a single Lazada order.",
    inputSchema: s.object(
      "Target order ID.",
      {
        country: countrySchema,
        order_id: s.nonEmptyString("Unique Lazada order ID."),
      },
      { optional: ["country"] },
    ),
    outputSchema: s.looseObject(
      "Order line items response.",
      {
        ...requestIdField,
        order_items: s.array(
          "Items contained in the order.",
          s.looseObject("A Lazada order line item.", {
            order_item_id: orderItemIdOutputSchema,
            order_id: { description: "Parent order ID.", type: ["string", "integer"] },
            sku: s.string("Seller SKU."),
            status: s.string("Current fulfillment status of the item."),
          }),
        ),
      },
      { required: ["order_items"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "get_multiple_order_items",
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve line items for up to 50 Lazada orders in a single request.",
    inputSchema: s.object(
      "List of order IDs to inspect.",
      {
        country: countrySchema,
        order_ids: s.stringArray("Order IDs to fetch (1 to 50 orders).", {
          minItems: 1,
          maxItems: 50,
          uniqueItems: true,
          itemDescription: "A numeric Lazada order ID.",
        }),
      },
      { optional: ["country"] },
    ),
    outputSchema: s.looseObject(
      "Batch order items response.",
      {
        ...requestIdField,
        orders: s.array(
          "Order entries containing their line items.",
          s.looseObject("One order and its order_items array.", {
            order_id: orderIdOutputSchema,
            order_items: s.array(
              "Line items belonging to this order.",
              s.looseObject("A Lazada order line item.", {
                order_item_id: orderItemIdOutputSchema,
                status: s.string("Current fulfillment status of the item."),
              }),
            ),
          }),
        ),
      },
      { required: ["orders"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "get_shipment_providers",
    operationType: "read",
    requiredScopes: [],
    description: "Query available shipment providers and allocation types before packing Lazada order items.",
    inputSchema: s.object(
      "Orders and item IDs to check for available shipment providers.",
      {
        country: countrySchema,
        orders: s.array(
          "Orders to query (1 to 20 orders).",
          s.requiredObject("Order and order item IDs.", {
            order_id: s.nonEmptyString("Numeric Lazada order ID."),
            order_item_ids: s.stringArray("Numeric order item IDs within the order.", {
              minItems: 1,
              uniqueItems: true,
              itemDescription: "A numeric Lazada order item ID.",
            }),
          }),
          { minItems: 1, maxItems: 20 },
        ),
      },
      { optional: ["country"] },
    ),
    outputSchema: s.looseObject(
      "Shipment provider options response.",
      {
        ...requestIdField,
        result: s.looseObject("Upstream shipment provider result object.", {}),
      },
      { required: ["result"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "pack_orders",
    operationType: "write",
    requiredScopes: [],
    description:
      "Pack pending or repacked Lazada order items into fulfillment packages and retrieve generated package IDs and tracking numbers.",
    inputSchema: s.object(
      "Orders, order item IDs, and delivery options for packing.",
      {
        country: countrySchema,
        pack_order_list: s.array(
          "Orders and item IDs to pack (1 to 20 orders).",
          s.requiredObject("Order and its item IDs to pack.", {
            order_id: s.nonEmptyString("Numeric Lazada order ID."),
            order_item_list: s.stringArray("Numeric order item IDs to pack together.", {
              minItems: 1,
              uniqueItems: true,
              itemDescription: "A numeric Lazada order item ID.",
            }),
          }),
          { minItems: 1, maxItems: 20 },
        ),
        delivery_type: s.stringEnum("Delivery type required by Lazada pack API. Defaults to dropship.", ["dropship"], {
          default: "dropship",
        }),
        shipping_allocate_type: s.nonEmptyString(
          "Shipping allocation type returned by get_shipment_providers (for example TFS, NTFS, or DBS).",
        ),
        shipment_provider_code: s.nonEmptyString(
          "Selected shipment provider code returned by get_shipment_providers. Required when shipping_allocate_type is NTFS (cross-border); omitted for TFS and DBS.",
        ),
      },
      { optional: ["country", "delivery_type", "shipment_provider_code"] },
    ),
    outputSchema: s.looseObject(
      "Order packing response.",
      {
        ...requestIdField,
        result: s.looseObject("Upstream pack result containing package_id and tracking_number.", {}),
      },
      { required: ["result"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "mark_packages_ready_to_ship",
    operationType: "write",
    requiredScopes: [],
    description: "Mark up to 20 packed Lazada fulfillment packages as Ready to Ship (RTS).",
    inputSchema: s.object(
      "Package IDs returned by pack_orders to mark ready to ship.",
      {
        country: countrySchema,
        package_ids: s.stringArray("Package IDs to mark Ready to Ship (1 to 20 packages).", {
          minItems: 1,
          maxItems: 20,
          uniqueItems: true,
          itemDescription: "A Lazada fulfillment package ID.",
        }),
      },
      { optional: ["country"] },
    ),
    outputSchema: s.looseObject(
      "Ready to Ship response.",
      {
        ...requestIdField,
        result: s.looseObject("Upstream Ready to Ship result.", {}),
      },
      { required: ["result"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "get_package_documents",
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve Air Waybill (AWB) shipping labels or documents for up to 20 Lazada fulfillment packages.",
    inputSchema: s.object(
      "Document format and package IDs.",
      {
        country: countrySchema,
        doc_type: s.stringEnum("Document output format.", ["PDF", "HTML"]),
        package_ids: s.stringArray("Package IDs to print (1 to 20 packages).", {
          minItems: 1,
          maxItems: 20,
          uniqueItems: true,
          itemDescription: "A Lazada fulfillment package ID.",
        }),
        print_item_list: s.boolean("Whether to include item details on the AWB label."),
      },
      { optional: ["country", "print_item_list"] },
    ),
    outputSchema: s.looseObject(
      "Package document response.",
      {
        ...requestIdField,
        result: s.looseObject("Upstream document URL or content payload.", {}),
      },
      { required: ["result"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "get_order_trace",
    operationType: "read",
    requiredScopes: [],
    description: "Query logistics tracking events and milestones for a Lazada order after Ready to Ship.",
    inputSchema: s.object(
      "Order ID and optional package or locale filters.",
      {
        country: countrySchema,
        order_id: s.nonEmptyString("Lazada order ID."),
        locale: s.nonEmptyString("Language locale for tracking event descriptions (for example en)."),
        ofc_package_id_list: s.stringArray("Optional fulfillment package IDs to filter tracking details.", {
          uniqueItems: true,
          itemDescription: "A Lazada OFC package ID.",
        }),
      },
      { optional: ["country", "locale", "ofc_package_id_list"] },
    ),
    outputSchema: s.looseObject(
      "Order logistics trace response.",
      {
        ...requestIdField,
        result: s.looseObject("Upstream logistics tracking modules and events.", {}),
      },
      { required: ["result"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "list_reverse_orders",
    operationType: "read",
    requiredScopes: [],
    description: "List reverse order items (returns, refunds, and cancellations) for the connected Lazada seller.",
    inputSchema: s.object(
      "Reverse order filters and pagination parameters.",
      {
        country: countrySchema,
        page_no: s.positiveInteger("One-based page number. Defaults to 1.", { default: 1 }),
        page_size: limitField(100, "Maximum number of reverse order lines per page (1 to 100). Defaults to 20."),
        trade_order_id: s.nonEmptyString("Filter by original forward trade order ID."),
        reverse_order_id: s.nonEmptyString("Filter by specific reverse order ID."),
        return_to_type: s.nonEmptyString("Filter by return destination type (for example RTM)."),
        request_type_list: s.stringArray("Filter by request type (for example ONLY_REFUND, RETURN_AND_REFUND).", {
          minItems: 1,
          uniqueItems: true,
          itemDescription: "A reverse request type.",
        }),
        reverse_status_list: s.stringArray("Filter by reverse order statuses.", {
          minItems: 1,
          uniqueItems: true,
          itemDescription: "A Lazada reverse order status.",
        }),
        ofc_status_list: s.stringArray("Filter by fulfillment center reverse statuses.", {
          minItems: 1,
          uniqueItems: true,
          itemDescription: "A Lazada OFC reverse status.",
        }),
        reverse_order_line_time_range_start: s.nonNegativeInteger(
          "Lower bound for reverse order line creation time in Unix milliseconds.",
        ),
        reverse_order_line_time_range_end: s.nonNegativeInteger(
          "Upper bound for reverse order line creation time in Unix milliseconds.",
        ),
        reverse_order_line_modified_time_range_start: s.nonNegativeInteger(
          "Lower bound for reverse order line update time in Unix milliseconds.",
        ),
        reverse_order_line_modified_time_range_end: s.nonNegativeInteger(
          "Upper bound for reverse order line update time in Unix milliseconds.",
        ),
      },
      {
        optional: [
          "country",
          "page_no",
          "page_size",
          "trade_order_id",
          "reverse_order_id",
          "return_to_type",
          "request_type_list",
          "reverse_status_list",
          "ofc_status_list",
          "reverse_order_line_time_range_start",
          "reverse_order_line_time_range_end",
          "reverse_order_line_modified_time_range_start",
          "reverse_order_line_modified_time_range_end",
        ],
      },
    ),
    outputSchema: s.looseObject(
      "Reverse orders response.",
      {
        ...requestIdField,
        result: s.looseObject("Upstream paginated reverse order items result.", {}),
      },
      { required: ["result"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "list_payout_statuses",
    operationType: "read",
    requiredScopes: [],
    description: "Retrieve seller payout statements and settlement statuses created after a given date.",
    inputSchema: s.object(
      "Payout query parameters.",
      {
        country: countrySchema,
        created_after: s.nonEmptyString(
          "Start date or ISO 8601 timestamp for payout statements (for example 2026-01-01).",
        ),
      },
      { optional: ["country"] },
    ),
    outputSchema: s.looseObject(
      "Payout statements response.",
      {
        ...requestIdField,
        statements: s.array(
          "Seller payout statement records.",
          s.looseObject("A Lazada payout statement.", {
            statement_number: s.string("Unique statement number."),
            payout: s.string("Net payout amount."),
            paid: s.string("Payment status indicator (1 for paid, 0 for unpaid)."),
          }),
        ),
      },
      { required: ["statements"] },
    ),
  }),
  defineProviderAction("lazada", {
    name: "list_transaction_details",
    operationType: "read",
    requiredScopes: [],
    description: "Query seller transaction and fee ledger entries within a date range (up to 180 days).",
    inputSchema: s.object(
      "Transaction date range, optional filters, and pagination parameters.",
      {
        country: countrySchema,
        start_time: s.nonEmptyString("Start date for transaction records (for example 2026-01-01)."),
        end_time: s.nonEmptyString(
          "End date for transaction records (for example 2026-01-31). Range must not exceed 180 days.",
        ),
        trans_type: s.nonEmptyString("Optional transaction type ID filter."),
        trade_order_id: s.nonEmptyString("Optional forward trade order ID filter."),
        trade_order_line_id: s.nonEmptyString("Optional order item ID filter."),
        offset: offsetField,
        limit: s.integer("Maximum number of transaction lines to return (1 to 500).", {
          minimum: 1,
          maximum: 500,
        }),
      },
      {
        optional: ["country", "trans_type", "trade_order_id", "trade_order_line_id", "offset", "limit"],
      },
    ),
    outputSchema: s.looseObject(
      "Transaction ledger response.",
      {
        ...requestIdField,
        transactions: s.array(
          "Seller transaction ledger lines.",
          s.looseObject("A Lazada transaction detail entry.", {
            transaction_number: s.string("Unique transaction number."),
            amount: s.string("Transaction amount."),
            transaction_type: s.string("Transaction fee or revenue type."),
          }),
        ),
      },
      { required: ["transactions"] },
    ),
  }),
];
