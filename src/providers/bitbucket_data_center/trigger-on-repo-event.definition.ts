import type { TriggerKeySnapshot } from "../../triggers/common/types.ts";

import { jsonSchema as s } from "../../core/json-schema.ts";

// pr:to_ref_updated is left out because Bitbucket does not offer it (BSERV-14136).
const events = [
  "repo:refs_changed",
  "repo:modified",
  "repo:forked",
  "repo:comment:added",
  "repo:comment:edited",
  "repo:comment:deleted",
  "repo:secret_detected",
  "mirror:repo_synchronized",
  "pr:opened",
  "pr:from_ref_updated",
  "pr:modified",
  "pr:reviewer:updated",
  "pr:reviewer:approved",
  "pr:reviewer:unapproved",
  "pr:reviewer:needs_work",
  "pr:merged",
  "pr:declined",
  "pr:deleted",
  "pr:comment:added",
  "pr:comment:edited",
  "pr:comment:deleted",
];

export const snapshot: TriggerKeySnapshot & { readonly type: "integration" } = {
  key: "bitbucket_data_center.on_repo_event",
  provider: "bitbucket_data_center",
  name: "on_repo_event",
  displayName: "Repository Event",
  description: "Triggers when selected Bitbucket Data Center webhook events occur in a repository.",
  definitionVersion: 1,
  type: "integration",
  endpoint: {
    methods: ["POST"],
    body: { formats: ["json"], allowArray: false, allowEmpty: false },
    successStatus: 200,
  },
  configInputs: [
    { handle: "projectKey", jsonSchema: s.string({ minLength: 1 }), nullable: false },
    { handle: "repositorySlug", jsonSchema: s.string({ minLength: 1 }), nullable: false },
    {
      handle: "events",
      jsonSchema: s.array(s.stringEnum(events), { minItems: 1, uniqueItems: true }),
      nullable: false,
    },
  ],
  outputs: [
    { handle: "event", jsonSchema: s.string(), nullable: false },
    { handle: "deliveryId", jsonSchema: s.string(), nullable: false },
    { handle: "body", jsonSchema: { type: "object" }, nullable: false },
  ],
};
