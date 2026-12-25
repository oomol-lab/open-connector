import type { ProviderDefinition } from "../../core/types.ts";

import { mailmanapiActions } from "./actions.ts";

const service = "mailmanapi";

export const provider: ProviderDefinition = {
  service,
  displayName: "MailmanAPI",
  categories: ["Communication", "Productivity"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "mm_test_... or mm_live_...",
      description:
        "MailmanAPI key sent as a Bearer token. Create one under API keys in your account: https://mailmanapi.com/account/keys. A test key is free and never prints or mails anything.",
    },
  ],
  homepageUrl: "https://mailmanapi.com",
  actions: mailmanapiActions,
};
