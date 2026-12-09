import type { ProviderTranslation } from "../types.ts";

export const translation: ProviderTranslation = {
  description:
    "以登录用户本人的身份使用 Slack：以其身份读取、搜索和发送消息。若粘贴机器人令牌，则以该机器人的身份操作，且无法搜索。如需以机器人身份发送消息或接收机器人事件，请使用 Slack Bot。",
  auth: {
    api_key: {
      label: "访问令牌",
      placeholder: "xoxb-... 或 xoxp-...",
      description:
        "通过 Authorization Bearer 请求头使用 Slack 机器人令牌或用户令牌。创建 Slack 应用并将其安装到工作区，然后从 OAuth & Permissions 页面复制机器人令牌或用户令牌。",
    },
    oauth2: {
      authorizationOptions: {
        "search:read": {
          label: "搜索消息（旧版）",
          description:
            "为自建内部 Slack 应用启用 search_messages。此旧版权限在 Marketplace 应用中受限；实时搜索权限用于 search_context。",
        },
        "search:read.public": {
          label: "搜索公开频道",
          description: "为内部应用或已上架 Slack Marketplace 的应用启用公开频道 search_context 搜索。",
        },
        "search:read.private": {
          label: "搜索私有频道",
          description:
            "将 search_context 扩展到你有权访问的私有频道，需同时申请 search:read.public 并在 Slack 内确认授权。",
        },
      },
    },
  },
};
