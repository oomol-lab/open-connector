import type { ProviderDefinition } from "../../core/types.ts";

import { limrunMcpActions } from "./actions.ts";
import { limrunMcpEndpoint, limrunMcpIssuer } from "./endpoints.ts";

const service = "limrun_mcp";

/**
 * Limrun provider backed by Limrun's official remote MCP server.
 *
 * The server is the stateless way to drive a running device: screenshots, element trees, taps,
 * typing and shell commands. An API key connects directly. OAuth uses a public PKCE client
 * issued by dynamic registration, and its grant is limited to the MCP surface.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "Limrun MCP",
  description:
    "Create cloud iOS simulators, Android emulators and macOS virtual machines and drive them with screenshots, taps, typing and shell commands.",
  categories: ["Developer Tools", "Infrastructure"],
  authTypes: ["oauth2", "api_key"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: `${limrunMcpIssuer}/authn/oauth/authorize`,
      tokenUrl: `${limrunMcpIssuer}/authn/oauth/token`,
      revocationUrl: `${limrunMcpIssuer}/authn/oauth/revoke`,
      scopes: ["mcp"],
      tokenEndpointAuthMethod: "none",
      pkce: { method: "S256" },
      authorizationParams: { resource: limrunMcpEndpoint },
      clientSetup: {
        docsUrl: "https://docs.limrun.com/agents/remote-mcp",
        steps: [
          "Copy the Callback URL shown below.",
          `POST {"client_name":"Open Connector","redirect_uris":["<Callback URL>"],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none","scope":"mcp"} as JSON to ${limrunMcpIssuer}/authn/oauth/register.`,
          "Copy the returned client_id into the Client ID field below and leave Client Secret empty.",
          "Connect with OAuth and approve access in the Limrun console.",
        ],
      },
    },
    {
      type: "api_key",
      label: "API Key",
      placeholder: "lim_...",
      description:
        "Limrun API key sent to the MCP server as an Authorization: Bearer header. Create one in the Limrun console under Settings > API Keys: https://console.limrun.com. Instances created through it are billed to the key's organization until they terminate.",
    },
  ],
  homepageUrl: "https://docs.limrun.com/agents/remote-mcp",
  actions: limrunMcpActions,
};
