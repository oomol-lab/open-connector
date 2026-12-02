import type { ProviderDefinition } from "../../core/types.ts";

import { actions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "gpt_trainer",
  displayName: "GPT-trainer",
  categories: ["AI"],
  homepageUrl: "https://gpt-trainer.com",
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "GPT_TRAINER_API_KEY",
      description:
        "In https://app.gpt-trainer.com, open Account > API Keys > Generate new key. See https://guide.gpt-trainer.com/api-reference/api-key-setup. Connecting checks access by listing your chatbots.",
    },
  ],
  actions: actions,
};
