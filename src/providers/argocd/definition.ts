import type { ProviderDefinition } from "../../core/types.ts";

import { argocdActions } from "./actions.ts";
import { snapshot } from "./trigger-on-application-event.definition.ts";
import { triggerPermissions } from "./trigger-permissions.ts";

const service = "argocd";

export const provider: ProviderDefinition = {
  service,
  displayName: "Argo CD",
  description:
    "Check what is deployed, find out why an application is unhealthy or out of sync, sync or roll back, and get notified of sync and health changes on an Argo CD server.",
  categories: ["Developer Tools", "Infrastructure"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Token",
      placeholder: "Enter an Argo CD API token",
      description:
        "An Argo CD token, sent as a Bearer token. Use a project role token from `argocd proj role create-token` to limit the connection to one project, or an account token from `argocd account generate-token` for an account with the apiKey capability. Grant only the permissions this connection needs. See https://argo-cd.readthedocs.io/en/stable/operator-manual/user-management/.",
      extraFields: [
        {
          key: "baseUrl",
          label: "Server URL",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "https://argocd.example.com",
          description:
            "The URL you open Argo CD at, including the root path if it is served under one. Public HTTPS addresses work by default; private-network servers and plain HTTP require OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK in the self-hosted runtime. Unsafe local, reserved, and cloud-metadata targets always remain blocked.",
        },
        {
          key: "caCertificate",
          label: "CA Certificate",
          inputType: "textarea",
          required: false,
          secret: false,
          placeholder: "-----BEGIN CERTIFICATE-----",
          description:
            "The certificate authority that signed the server's certificate, as PEM or base64-encoded PEM. Needed unless the certificate chains to a public CA. Requires a Node.js or Bun runtime; Cloudflare Workers cannot trust a custom CA.",
        },
      ],
    },
  ],
  homepageUrl: "https://argo-cd.readthedocs.io",
  actions: argocdActions,
  triggers: [snapshot],
  triggerPermissions,
};
