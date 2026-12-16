import type { ProviderDefinition } from "../../core/types.ts";

import { weknoraActions } from "./actions.ts";

const service = "weknora";

export const provider: ProviderDefinition = {
  service,
  displayName: "WeKnora",
  description:
    "Manage knowledge bases, ingest documents, run hybrid and reranked retrieval, manage chunks, tags, FAQs, and wiki pages, and query a self-hosted Tencent WeKnora instance.",
  categories: ["AI", "Productivity"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sk-...",
      description:
        "A WeKnora API key created in workspace settings under Publishing & Integrations > API Integration. The key is sent in the X-API-Key header.",
      extraFields: [
        {
          key: "baseUrl",
          label: "Instance URL",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "https://weknora.example.com",
          description:
            "The HTTP or HTTPS URL of your WeKnora instance, with or without the /api/v1 path suffix. Public addresses work by default; private/overlay targets require the self-hosted runtime to enable OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK. Unsafe local, reserved, and cloud-metadata targets always remain blocked.",
        },
        {
          key: "tenantId",
          label: "Workspace ID",
          inputType: "text",
          required: false,
          secret: false,
          placeholder: "1",
          description:
            "Optional positive integer workspace ID sent in the X-Tenant-ID header. Required when using a platform API key to target a workspace, or when using External User HMAC Secret (signed_token mode); omit for standard workspace-scoped API keys.",
        },
        {
          key: "externalUserId",
          label: "External User ID",
          inputType: "text",
          required: false,
          secret: false,
          placeholder: "user-123",
          description:
            "Optional external user ID (up to 128 UTF-8 bytes, no control characters) for workspaces configured with API external user principals. Sent in the X-External-User-ID header in direct mode, or used as the JWT sub claim when External User HMAC Secret is set. Applies to workspace API keys only.",
        },
        {
          key: "externalUserHmacSecret",
          label: "External User HMAC Secret",
          inputType: "password",
          required: false,
          secret: true,
          placeholder: "Shared HMAC secret for signed_token mode",
          description:
            "Optional HMAC-SHA256 secret configured in workspace api-principal-config for signed_token mode. When set, External User ID and Workspace ID (tenantId) are required; each request sends a short-lived HS256 JWT in the X-External-User-Token header instead of X-External-User-ID.",
        },
      ],
    },
  ],
  homepageUrl: "https://weknora.weixin.qq.com",
  actions: weknoraActions,
};
