import type { TriggerPermission } from "../../triggers/metadata.ts";
export const triggerPermissions: TriggerPermission[] = [
  {
    id: "tiktok_shop.on_shop_event",
    name: "Shop Event",
    description: "Manages TikTok Shop webhooks via the Event API and receives subscribed shop events.",
    providerPermissions: [],
    instructions:
      "Enable the Event API and topic-specific scopes in TikTok Shop Partner Center. Event-level permissions are validated by TikTok Shop.",
  },
];
