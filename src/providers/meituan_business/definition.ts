import type { ProviderDefinition } from "../../core/types.ts";

import { meituanBusinessActions } from "./actions.ts";

const service = "meituan_business";

export const provider: ProviderDefinition = {
  service,
  displayName: "Meituan Business",
  description:
    "Use Meituan AI Hub enterprise tools for weather, time, and vision AI, including OCR, image understanding, and image generation.",
  categories: ["AI", "Location"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "Enterprise Developer Token",
      placeholder: "MEITUAN_BUSINESS_TOKEN",
      description:
        "Meituan AI Hub enterprise developer Token used to call Meituan Weather, Time, and Vision AI tools. Create it in the AI Hub credential management page at https://developer.meituan.com/zh/v2/isv/aiHub/tokenManage after your enterprise developer account is approved. The Token is verified when the first business query runs because Meituan does not provide a lightweight validation endpoint.",
    },
  ],
  homepageUrl: "https://developer.meituan.com/zh/v2/dev/doc",
  actions: meituanBusinessActions,
};
