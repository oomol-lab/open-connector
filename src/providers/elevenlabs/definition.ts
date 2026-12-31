import type { ProviderDefinition } from "../../core/types.ts";

import { elevenlabsActions } from "./actions.ts";

const service = "elevenlabs";

export const provider: ProviderDefinition = {
  service,
  displayName: "ElevenLabs",
  categories: ["AI", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "xi-api-key",
      description:
        "Your ElevenLabs API key needs User Read (user_read) permission to verify your account when connecting. Create or manage keys under Developers > API Keys.",
    },
  ],
  homepageUrl: "https://elevenlabs.io",
  actions: elevenlabsActions,
};
