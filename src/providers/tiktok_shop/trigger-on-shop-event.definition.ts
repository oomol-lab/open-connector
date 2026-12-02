import type { TriggerKeySnapshot } from "../../triggers/common/types.ts";
export const eventTypes: readonly [
  "ORDER_STATUS_CHANGE",
  "REVERSE_STATUS_UPDATE",
  "RECIPIENT_ADDRESS_UPDATE",
  "PACKAGE_UPDATE",
  "PRODUCT_STATUS_CHANGE",
  "SELLER_DEAUTHORIZATION",
  "UPCOMING_AUTHORIZATION_EXPIRATION",
  "CANCELLATION_STATUS_CHANGE",
  "RETURN_STATUS_CHANGE",
  "NEW_CONVERSATION",
  "NEW_MESSAGE",
  "PRODUCT_INFORMATION_CHANGE",
  "PRODUCT_CREATION",
  "PRODUCT_CATEGORY_CHANGE",
  "NEW_MESSAGE_LISTENER",
  "INVOICE_STATUS_CHANGE",
  "PRODUCT_AUDIT_STATUS_CHANGE",
  "AFTERSALES_REQUEST_STATUS_UPDATE",
  "RMA_STATUS_UPDATE",
] = [
  "ORDER_STATUS_CHANGE",
  "REVERSE_STATUS_UPDATE",
  "RECIPIENT_ADDRESS_UPDATE",
  "PACKAGE_UPDATE",
  "PRODUCT_STATUS_CHANGE",
  "SELLER_DEAUTHORIZATION",
  "UPCOMING_AUTHORIZATION_EXPIRATION",
  "CANCELLATION_STATUS_CHANGE",
  "RETURN_STATUS_CHANGE",
  "NEW_CONVERSATION",
  "NEW_MESSAGE",
  "PRODUCT_INFORMATION_CHANGE",
  "PRODUCT_CREATION",
  "PRODUCT_CATEGORY_CHANGE",
  "NEW_MESSAGE_LISTENER",
  "INVOICE_STATUS_CHANGE",
  "PRODUCT_AUDIT_STATUS_CHANGE",
  "AFTERSALES_REQUEST_STATUS_UPDATE",
  "RMA_STATUS_UPDATE",
] as const;
export const snapshot: TriggerKeySnapshot & { readonly type: "integration" } = {
  configInputs: [
    {
      handle: "shop_cipher",
      jsonSchema: {
        description: "TikTok Shop cipher identifying the authorized store to subscribe to.",
        minLength: 1,
        type: "string",
      },
      nullable: false,
    },
    {
      handle: "event_types",
      jsonSchema: {
        description: "TikTok Shop webhook event types to subscribe to via PUT /event/202309/webhooks.",
        items: { enum: eventTypes, type: "string" },
        maxItems: eventTypes.length,
        minItems: 1,
        type: "array",
        uniqueItems: true,
      },
      nullable: false,
    },
  ],
  definitionVersion: 1,
  description: "Triggers when subscribed TikTok Shop webhook events occur.",
  displayName: "Shop Event",
  endpoint: {
    body: { allowArray: false, allowEmpty: false, formats: ["json"] },
    methods: ["POST"],
    successStatus: 200,
  },
  key: "tiktok_shop.on_shop_event",
  name: "on_shop_event",
  outputs: [
    {
      handle: "eventType",
      jsonSchema: {
        description: "Resolved TikTok Shop webhook event_type string.",
        type: "string",
      },
      nullable: false,
    },
    {
      handle: "type",
      jsonSchema: {
        description: "Numeric webhook event type code from TikTok Shop payload.",
        type: "integer",
      },
      nullable: false,
    },
    {
      handle: "notificationId",
      jsonSchema: {
        description: "TikTok Shop tts_notification_id for delivery deduplication.",
        type: "string",
      },
      nullable: false,
    },
    {
      handle: "shopId",
      jsonSchema: {
        description: "TikTok Shop numeric shop_id string.",
        type: "string",
      },
      nullable: false,
    },
    {
      handle: "timestamp",
      jsonSchema: {
        description: "Unix epoch timestamp in seconds when TikTok Shop emitted the webhook.",
        type: "integer",
      },
      nullable: false,
    },
    {
      handle: "data",
      jsonSchema: {
        additionalProperties: true,
        description: "Event-specific TikTok Shop webhook data object.",
        type: "object",
      },
      nullable: false,
    },
    {
      handle: "body",
      jsonSchema: {
        additionalProperties: true,
        description: "Full parsed TikTok Shop webhook payload envelope.",
        type: "object",
      },
      nullable: false,
    },
  ],
  provider: "tiktok_shop",
  type: "integration",
} as const satisfies TriggerKeySnapshot & {
  readonly type: "integration";
};
