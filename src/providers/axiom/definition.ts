import type { ProviderDefinition } from "../../core/types.ts";

import { axiomActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "axiom",
  displayName: "Axiom",
  description:
    "Query logs, traces, events, and metrics in Axiom, add events, and manage datasets, monitors, notifiers, annotations, dashboards, saved queries, views, labels, API tokens, users, and roles.",
  categories: ["Data", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API token or personal access token",
      placeholder: "xaat-...",
      description:
        "Use an API token (xaat-...) for most actions. Create it in Axiom under Settings > API tokens > New API token > Advanced, and give it the capabilities that your actions list as required scopes, such as query|read. A personal access token (xapt-...) from Settings > Profile can do everything that you can do and also needs the Organization ID below. Only a personal access token can read or change organizations and your own user. Only an API token can add events. Guide: https://axiom.co/docs/reference/tokens",
      extraFields: [
        {
          key: "orgId",
          label: "Organization ID",
          inputType: "text",
          required: false,
          secret: false,
          placeholder: "my-org-a1b2",
          description:
            "Needed only for a personal access token. Leave it empty for an API token. Copy it from the top right corner of Settings in Axiom.",
        },
        {
          key: "edgeDomain",
          label: "Edge deployment",
          inputType: "text",
          required: false,
          secret: false,
          placeholder: "eu-central-1.aws.edge.axiom.co",
          description:
            "Leave it empty, and queries and new events go to the region of their dataset. Enter the domain when the token may not list datasets, such as a token that can only query or only add events. Enter it also for queries on a wildcard or a view when your organization's own datasets are not all in one region. Everything then goes to this region: us-east-1.aws.edge.axiom.co or eu-central-1.aws.edge.axiom.co. Axiom shows yours under Settings > General.",
        },
      ],
    },
  ],
  homepageUrl: "https://axiom.co",
  actions: axiomActions,
};
