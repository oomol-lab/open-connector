import type { ProviderDefinition } from "../../core/types.ts";

import { imagineartActions } from "./actions.ts";

/** ImagineArt's image and video generation API. */
export const provider: ProviderDefinition = {
  service: "imagineart",
  displayName: "ImagineArt",
  categories: ["AI", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      description:
        "Create an API key at https://platform.imagine.art. Requests use Bearer <redacted>; generation is billed in credits.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://www.imagine.art",
  actions: imagineartActions,
};
