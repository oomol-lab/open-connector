import { describe, expect, it } from "vitest";
import { describeProviderAuth } from "../../core/provider-setup.ts";
import { provider } from "./definition.ts";

describe("Sunsama MCP provider definition", () => {
  it("registers the OAuth client with the client_name Sunsama requires", () => {
    const auth = provider.auth[0];
    expect(auth?.type).toBe("oauth2");
    if (auth?.type !== "oauth2") return;

    const setup = describeProviderAuth(auth);
    expect(setup.type).toBe("oauth2");
    if (setup.type !== "oauth2") return;

    const registration = setup.clientSetup?.steps.find((step) =>
      step.includes("https://api.sunsama.com/oauth/register"),
    );
    expect(registration).toBeDefined();

    const request = registration?.match(/^POST (\{.*\}) as JSON to /)?.[1];
    expect(request).toBeDefined();
    expect(JSON.parse(request!)).toMatchObject({
      client_name: "Open Connector",
      redirect_uris: ["<Callback URL>"],
      token_endpoint_auth_method: "none",
    });
  });
});
