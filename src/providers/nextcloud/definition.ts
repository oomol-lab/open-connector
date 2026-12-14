import type { ProviderDefinition } from "../../core/types.ts";

import { nextcloudActions } from "./actions.ts";

const service = "nextcloud";

export const provider: ProviderDefinition = {
  service,
  displayName: "Nextcloud",
  description: "Read files and folders from a self-hosted Nextcloud instance through its WebDAV and OCS APIs.",
  categories: ["Productivity", "Storage"],
  authTypes: ["custom_credential"],
  auth: [
    {
      type: "custom_credential",
      fields: [
        {
          key: "baseUrl",
          label: "Nextcloud URL",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "https://cloud.example.com",
          description:
            "The HTTPS URL of your Nextcloud instance, without /remote.php or /ocs. Private or overlay-network URLs require the local runtime private-network opt-in.",
        },
        {
          key: "username",
          label: "Username",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "admin",
          description: "The Nextcloud user ID paired with the app password.",
        },
        {
          key: "appPassword",
          label: "App password",
          inputType: "password",
          required: true,
          secret: true,
          placeholder: "xxxx-xxxx-xxxx-xxxx-xxxx-xxxx",
          description:
            "A Nextcloud app password created under Personal settings > Security. Use an app password rather than the main account password.",
        },
      ],
      testAction: {
        actionName: "get_current_user",
        input: {},
      },
    },
  ],
  homepageUrl: "https://nextcloud.com",
  actions: nextcloudActions,
};
