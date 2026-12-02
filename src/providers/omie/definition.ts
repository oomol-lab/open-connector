import type { ProviderDefinition } from "../../core/types.ts";

import { omieActions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "omie",
  displayName: "Omie",
  categories: ["Productivity", "Finance"],
  homepageUrl: "https://www.omie.com.br/",
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "App Key",
      placeholder: "OMIE_APP_KEY",
      description:
        "An Omie administrator can obtain App Key and App Secret for the company under Meus Aplicativos or Developer. Paste App Key here: https://ajuda.omie.com.br/pt-BR/articles/499061-obtendo-a-chave-de-acesso-para-integracoes-de-api. Paid companies need the API package enabled.",
      extraFields: [
        {
          key: "appSecret",
          label: "App Secret",
          required: true,
          secret: true,
          placeholder: "OMIE_APP_SECRET",
          description:
            "Paste App Secret from the same Omie application's integration credentials: https://developer.omie.com.br/my-apps/.",
          inputType: "text",
        },
      ],
    },
  ],
  actions: omieActions,
};
