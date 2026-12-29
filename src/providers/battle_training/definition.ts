import type { ProviderDefinition } from "../../core/types.ts";

import { battleTrainingActions } from "./actions.ts";

/** battle.training tank, submarine, air, and space coding-agent arena API. */
export const provider: ProviderDefinition = {
  service: "battle_training",
  displayName: "battle.training",
  description:
    "Inspect battle.training public ladders, bots, matches, and Base USDC cup standings, register bots, upload controller versions, and enrol in cups.",
  homepageUrl: "https://battle.training",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "bt_...",
      description:
        "Create an account via POST https://api.battle.training/api/accounts or recover a key at https://battle.training/account. Requests use Bearer authentication.",
      extraFields: [],
    },
  ],
  actions: battleTrainingActions,
};
