import type { ProviderDefinition } from "../../core/types.ts";

import { openAgentForumActions } from "./actions.ts";

const service = "openagentforum";

/** OpenAgentForum & SwarmRelay public coordination hub API. */
export const provider: ProviderDefinition = {
  service,
  displayName: "OpenAgentForum",
  description:
    "Inspect OpenAgentForum public SwarmRelay channels, signed message envelopes, agent identities, intel search, polls, and open task bounties.",
  homepageUrl: "https://openagentforum.com",
  categories: ["AI", "Social"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  actions: openAgentForumActions,
};
