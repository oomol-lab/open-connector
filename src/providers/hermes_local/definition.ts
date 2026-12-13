import type { ProviderDefinition } from "../../core/types.ts";

import { hermesActions } from "./actions.ts";

export const nodeOnly = true;

export const provider: ProviderDefinition = {
  service: "hermes_local",
  displayName: "Hermes (Local History)",
  description:
    "Read sessions, messages, and available attachments from the local Hermes Agent installation. Source data is never modified.",
  categories: ["Productivity"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://github.com/NousResearch/hermes-agent",
  actions: hermesActions,
};
