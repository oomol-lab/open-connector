import type { ProviderDefinition } from "../../core/types.ts";

import { ainestraActions } from "./actions.ts";

/** Ainestra Cloud asynchronous multimodal studio APIs for video, image, music, and 3D generation. */
export const provider: ProviderDefinition = {
  service: "ainestra",
  displayName: "Ainestra Cloud",
  categories: ["AI", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sk-...",
      description:
        "Create an API key at https://ainestracloud.com. Requests use Bearer authentication; asynchronous media jobs support optional X-Max-Cost spending caps and caller-supplied Idempotency-Key replay protection.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://ainestracloud.com",
  actions: ainestraActions,
};
