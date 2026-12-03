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
            "Optional positive integer workspace ID sent in the X-Tenant-ID header. Required when using a platform API key to target a workspace; omit for standard workspace-scoped API keys.",
        },
      ],
    },
  ],
  homepageUrl: "https://weknora.weixin.qq.com",
  actions: weknoraActions,
};
