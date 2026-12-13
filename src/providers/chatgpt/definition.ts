import type { ProviderDefinition } from "../../core/types.ts";

import { chatgptActions } from "./actions.ts";

export const nodeOnly = true;

export const provider: ProviderDefinition = {
  service: "chatgpt",
  displayName: "ChatGPT History",
  description:
    "Read new and updated ChatGPT messages using the existing managed desktop sign-in. Runs directly in OpenConnector with durable forward capture and managed session renewal; historical backfill is deferred.",
  categories: ["Productivity"],
  homepageUrl: "https://chatgpt.com",
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  actions: chatgptActions,
};
