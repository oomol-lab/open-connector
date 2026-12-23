import type { AppData, AuthDefinition, CredentialField, OAuthConfig, ProviderDefinition } from "./model";

import { I18nProvider } from "@embra/i18n/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiPost } from "./api";
import { createAppI18n } from "./i18n";
import { clientConfigFieldsFor, initialClientConfigFieldValues, splitClientConfigFieldValues } from "./oauth-app-form";
import {
  configurableConnectionsForProvider,
  connectionDeletePath,
  connectionDisplayLabel,
  connectionSubmitLabel,
  createOAuthPopupFeatures,
  credentialConnectionRequestBody,
  isProviderLocallyAvailable,
  oauthAuthorizationRequestBody,
  oauthConfigForProvider,
  providerBrowserResetKey,
  ProvidersPage,
  shouldEnableConnectionSubmit,
  shouldShowConnectionActions,
  shouldShowDisconnectAction,
  startOAuthRefreshPolling,
  validateNewConnectionName,
} from "./providers-page";

const connectionForm = vi.hoisted(() => ({
  submit: undefined as ((event: { preventDefault(): void }) => void) | undefined,
}));

// Capture the rendered form's submit handler while keeping real React hooks and SSR rendering.
vi.mock("react/jsx-dev-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react/jsx-dev-runtime")>();
  return {
    ...actual,
    jsxDEV(...args: Parameters<typeof actual.jsxDEV>) {
      const [type, props] = args;
      const form = props as { className?: string; onSubmit?: typeof connectionForm.submit };
      if (type == "form" && form.className == "form-grid connection-form") connectionForm.submit = form.onSubmit;
      return actual.jsxDEV(...args);
    },
  };
});

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  apiPost: vi.fn().mockResolvedValue({ authorizationUrl: "" }),
}));

afterEach(() => {
  vi.useRealTimers();
});

describe("shouldShowConnectionActions", () => {
  it("hides connection actions for no-auth providers", () => {
    expect(shouldShowConnectionActions({ type: "no_auth" })).toBe(false);
  });

  it("shows connection actions when credentials or OAuth are required", () => {
    expect(shouldShowConnectionActions({ type: "api_key" })).toBe(true);
    expect(shouldShowConnectionActions({ type: "oauth2", scopes: [] })).toBe(true);
  });
});

describe("shouldShowDisconnectAction", () => {
  it("hides disconnect when the provider has no saved connection", () => {
    expect(shouldShowDisconnectAction(undefined)).toBe(false);
  });

  it("shows disconnect when the provider has a saved connection", () => {
    expect(shouldShowDisconnectAction({ service: "gmail", authType: "oauth2", metadata: {} })).toBe(true);
  });
});

describe("connectionSubmitLabel", () => {
  it("labels the OAuth action as a provider connection for new connections", () => {
    expect(connectionSubmitLabel({ type: "oauth2", scopes: [] }, false, "Gmail")).toBe("Connect Gmail");
  });

  it("labels the OAuth action as reconnect for existing connections", () => {
    expect(connectionSubmitLabel({ type: "oauth2", scopes: [] }, true, "Gmail")).toBe("Reconnect Gmail");
  });

  it("keeps credential submit labels generic", () => {
    expect(connectionSubmitLabel({ type: "api_key" }, false, "Stripe")).toBe("Save Connection");
  });
});

describe("shouldEnableConnectionSubmit", () => {
  it("disables OAuth start until an OAuth client is configured", () => {
    expect(shouldEnableConnectionSubmit({ type: "oauth2", scopes: [] }, undefined)).toBe(false);
  });

  it("enables OAuth start after an OAuth client is configured", () => {
    expect(
      shouldEnableConnectionSubmit(
        { type: "oauth2", scopes: [] },
        { service: "gmail", configured: true, clientId: "gmail-client-id" },
      ),
    ).toBe(true);
  });

  it("validates a manually entered OAuth client", () => {
    const auth: AuthDefinition = {
      type: "oauth2",
      scopes: [],
      clientFields: [
        { key: "clientSecret", label: "Client secret", inputType: "password", secret: true, required: true },
        {
          key: "tenant",
          location: "extra",
          label: "Tenant",
          inputType: "text",
          required: true,
          secret: false,
        },
      ],
    };

    expect(
      shouldEnableConnectionSubmit(auth, undefined, {
        clientId: "client-id",
        clientSecret: "",
        extraValues: { tenant: "common" },
      }),
    ).toBe(false);
    expect(
      shouldEnableConnectionSubmit(auth, undefined, {
        clientId: "client-id",
        clientSecret: "client-secret",
        extraValues: { tenant: "common" },
      }),
    ).toBe(true);
  });

  it("allows public OAuth clients without a secret", () => {
    expect(
      shouldEnableConnectionSubmit(
        {
          type: "oauth2",
          scopes: [],
          clientFields: [
            { key: "clientSecret", label: "Client secret", inputType: "password", secret: true, required: false },
          ],
        },
        undefined,
        {
          clientId: "public-client",
          clientSecret: "",
          extraValues: {},
        },
      ),
    ).toBe(true);
  });
});

describe("clientConfigFieldsFor", () => {
  const tenantField: CredentialField = {
    key: "tenant",
    location: "extra",
    label: "Tenant",
    inputType: "text",
    required: true,
    secret: false,
    defaultValue: "common",
  };

  it("uses the connector's extra client fields", () => {
    const auth: AuthDefinition = { type: "oauth2", scopes: [], clientFields: [tenantField] };

    expect(clientConfigFieldsFor(auth)).toEqual([tenantField]);
  });

  it("returns an empty array for non-oauth2 auth", () => {
    const auth: AuthDefinition = { type: "api_key" };

    expect(clientConfigFieldsFor(auth)).toEqual([]);
  });

  it("returns an empty array when the setup description has no client fields", () => {
    const auth: AuthDefinition = { type: "oauth2", scopes: [] };

    expect(clientConfigFieldsFor(auth)).toEqual([]);
  });
});

describe("initialClientConfigFieldValues", () => {
  const tenantField: CredentialField = {
    key: "tenant",
    location: "extra",
    label: "Tenant",
    inputType: "text",
    required: true,
    secret: false,
    defaultValue: "common",
  };

  it("falls back to the field's default value when nothing is stored", () => {
    expect(initialClientConfigFieldValues([tenantField], undefined)).toEqual({ tenant: "common" });
  });

  it("prefers a previously stored non-secret value over the default", () => {
    const config: OAuthConfig = {
      service: "microsoft_todo",
      configured: true,
      clientId: "client-id",
      extra: { tenant: "consumers" },
    };

    expect(initialClientConfigFieldValues([tenantField], config)).toEqual({ tenant: "consumers" });
  });

  it("leaves the value empty when there is neither a stored value nor a default", () => {
    const field: CredentialField = { ...tenantField, defaultValue: undefined };

    expect(initialClientConfigFieldValues([field], undefined)).toEqual({ tenant: "" });
  });
});

describe("splitClientConfigFieldValues", () => {
  const tenantField: CredentialField = {
    key: "tenant",
    location: "extra",
    label: "Tenant",
    inputType: "text",
    required: true,
    secret: false,
  };
  const appSecretField: CredentialField = {
    key: "appSecret",
    label: "App secret",
    inputType: "password",
    required: true,
    secret: true,
    location: "secretExtra",
  };

  it("routes fields without a location to extra", () => {
    const { extra, secretExtra } = splitClientConfigFieldValues([tenantField], { tenant: "consumers" });

    expect(extra).toEqual({ tenant: "consumers" });
    expect(secretExtra).toEqual({});
  });

  it("routes fields marked secretExtra separately from extra", () => {
    const { extra, secretExtra } = splitClientConfigFieldValues([tenantField, appSecretField], {
      tenant: "consumers",
      appSecret: "shh",
    });

    expect(extra).toEqual({ tenant: "consumers" });
    expect(secretExtra).toEqual({ appSecret: "shh" });
  });
});

describe("ProvidersPage OAuth client settings", () => {
  it("shows an edit action for a configured OAuth app", () => {
    const markup = renderProvidersPage(providerData, "/providers/gmail");

    expect(markup).toContain("Authorization settings");
    expect(markup).not.toContain("Reset Default App");
  });

  it("offers manual input only when connection-scoped OAuth clients are available", () => {
    const availableMarkup = renderProvidersPage(
      {
        ...providerData,
        oauthConfigs: [
          {
            service: "gmail",
            configured: false,
            customClientAvailable: true,
            clientId: null,
            expectedRedirectUri: "http://localhost:3000/oauth/callback",
          },
        ],
      },
      "/providers/gmail",
    );
    const unavailableMarkup = renderProvidersPage(
      {
        ...providerData,
        oauthConfigs: [{ service: "gmail", configured: false, customClientAvailable: false, clientId: null }],
      },
      "/providers/gmail",
    );

    expect(availableMarkup).toContain("Default App");
    expect(availableMarkup).toContain("Custom App");
    expect(unavailableMarkup).not.toContain("Custom App");
  });
});

describe("ProvidersPage route shell", () => {
  it("renders only the provider browser at /providers", () => {
    const markup = renderProvidersPage(providerData, "/providers");

    expect(markup).toContain("Providers");
    expect(markup).toContain("Showing 1 / 1");
    expect(markup).not.toContain("Reset Default App");
  });

  it("keeps task-oriented scenarios available in the full catalog", () => {
    const markup = renderProvidersPage(
      {
        ...providerData,
        providers: [{ ...oauthProvider, scenario: "communication" }],
      },
      "/providers",
    );

    expect(markup).toContain("Discover connections");
    expect(markup).toContain("Browse by task");
    expect(markup).toContain('<section class="provider-scenario-section"');
    expect(markup).not.toContain("provider-scenario-disclosure");
    expect(markup).toContain("Collaboration &amp; knowledge");
  });

  it("shows the full catalog after a local credential is configured", () => {
    const markup = renderProvidersPage(
      {
        ...providerData,
        providers: [oauthProvider, noAuthProvider],
        connections: [{ service: "gmail", authType: "oauth2", configured: true, metadata: {} }],
      },
      "/providers",
    );

    expect(markup).toContain("Discover connections");
    expect(markup).toContain('Configured connections <span class="provider-view-count">1</span>');
    expect(markup).toContain("Gmail");
    expect(markup).toContain("Clock");
    expect(markup).toContain("Showing 2 / 2");
  });

  it("renders a full provider detail page at /providers/:service", () => {
    const markup = renderProvidersPage(providerData, "/providers/gmail");

    expect(markup).toContain("Back to providers");
    expect(markup).toContain("Connection");
    expect(markup).toContain("Scopes requested by this provider");
  });

  it("places provider connection status beside the detail title", () => {
    const markup = renderProvidersPage(providerData, "/providers/gmail");

    expect(markup).toContain(
      'class="provider-detail-heading-title"><h2>Gmail</h2><span class="provider-status-badges"',
    );
    expect(markup.match(/provider-status-badges/g)?.length ?? 0).toBe(1);
  });

  it("renders provider descriptions in the detail header", () => {
    const markup = renderProvidersPage(
      {
        ...providerData,
        providers: [
          {
            ...oauthProvider,
            description: "Connect Gmail to send and inspect mailbox actions.",
          },
        ],
      },
      "/providers/gmail",
    );

    expect(markup).toContain("Connect Gmail to send and inspect mailbox actions.");
    expect(markup).toContain('class="provider-detail-description"');
  });

  it("does not render a default provider description", () => {
    const markup = renderProvidersPage(providerData, "/providers/gmail");

    expect(markup).not.toContain("provider-detail-description");
  });

  it("labels no-auth providers as no setup instead of configured", () => {
    const markup = renderProvidersPage(
      {
        ...providerData,
        providers: [noAuthProvider],
        connections: [{ service: "clock", authType: "no_auth", virtual: true, metadata: {} }],
        oauthConfigs: [],
      },
      "/providers",
    );

    expect(markup).toContain("No setup");
    expect(markup).not.toContain(">Configured</span>");
  });

  it("shows an OAuth client warning when OAuth config is missing", () => {
    const markup = renderProvidersPage({ ...providerData, oauthConfigs: [] }, "/providers/gmail");

    expect(markup).toContain("OAuth client required");
    expect(markup).toContain("Configure Default App");
  });

  it("does not show an OAuth warning when an API-key connection is already usable", () => {
    const githubProvider: ProviderDefinition = {
      ...oauthProvider,
      service: "github",
      displayName: "GitHub",
      authTypes: ["oauth2", "api_key"],
      auth: [{ type: "oauth2", scopes: [] }, { type: "api_key" }],
    };
    const markup = renderProvidersPage(
      {
        ...providerData,
        providers: [githubProvider],
        connections: [
          {
            id: "github-default",
            service: "github",
            connectionName: "default",
            authType: "api_key",
            configured: true,
            metadata: {},
          },
        ],
        oauthConfigs: [],
      },
      "/providers/github",
    );

    expect(markup).toContain("Configured");
    expect(markup).toContain("Saved connections: 1. Select one to manage or add another.");
    expect(markup).not.toContain("OAuth client required");
    expect(markup).not.toContain('class="form-grid connection-form"');
  });

  it("shows every named connection and only safe account profile fields", () => {
    const markup = renderProvidersPage(
      {
        ...providerData,
        connections: [
          {
            id: "gmail-default",
            service: "gmail",
            connectionName: "default",
            authType: "oauth2",
            configured: true,
            default: true,
            sharedWith: ["googlesheets"],
            profile: { displayName: "personal@example.com" },
            metadata: { accessToken: "must-not-render" },
          },
          {
            id: "gmail-work",
            service: "gmail",
            connectionName: "work",
            authType: "oauth2",
            configured: true,
            profile: { displayName: "work@example.com" },
            metadata: { refreshToken: "must-not-render-either" },
          },
        ],
      },
      "/providers/gmail",
    );

    expect(markup).toContain("default · personal@example.com");
    expect(markup).toContain("work · work@example.com");
    expect(markup).toContain("Shares authorization with Google Sheets");
    expect(markup).toContain(">Reconnect<");
    expect(markup).toContain("Authorization settings");
    expect(markup).toContain("Disconnect");
    expect(markup).not.toContain('class="form-grid connection-form"');
    expect(markup).toContain("2 connections");
    expect(markup).toContain("Add Connection");
    expect(markup).not.toContain("Reconnect Gmail");
    expect(markup).not.toContain("Clear selection");
    expect(markup).not.toContain("must-not-render");
  });

  it("keeps the original connection form visible when no connection exists", () => {
    const markup = renderProvidersPage(providerData, "/providers/gmail");

    expect(markup).toContain('value="default"');
    expect(markup).toContain("Connect Gmail");
    expect(markup).toContain("Authorization settings");
    expect(markup).not.toContain("Add Connection");
  });

  it("lists OAuth and API-key connections together before opening either editor", () => {
    const githubProvider: ProviderDefinition = {
      ...oauthProvider,
      service: "github",
      displayName: "GitHub",
      authTypes: ["oauth2", "api_key"],
      auth: [
        { type: "oauth2", scopes: [] },
        {
          type: "api_key",
          fields: [
            { key: "apiKey", label: "Personal access token", inputType: "password", required: true, secret: true },
          ],
        },
      ],
    };
    const markup = renderProvidersPage(
      {
        ...providerData,
        providers: [githubProvider],
        connections: [
          {
            id: "github-personal",
            service: "github",
            connectionName: "personal",
            authType: "oauth2",
            configured: true,
            profile: { displayName: "octocat" },
            metadata: {},
          },
          {
            id: "github-work",
            service: "github",
            connectionName: "work",
            authType: "api_key",
            configured: true,
            profile: { displayName: "work account" },
            metadata: {},
          },
        ],
      },
      "/providers/github",
    );

    expect(markup).toContain("personal · octocat");
    expect(markup).toContain("work · work account");
    expect(markup).toContain("Add Connection");
    expect(markup).not.toContain("Connection name");
    expect(markup).not.toContain("Personal access token");
  });

  it("shows catalog-only providers as unavailable without connection controls", () => {
    const data = { ...providerData, providers: [catalogOnlyProvider], oauthConfigs: [] };
    const browserMarkup = renderProvidersPage(data, "/providers");
    const detailMarkup = renderProvidersPage(data, "/providers/catalog-only");

    expect(browserMarkup).toContain("Unavailable");
    expect(browserMarkup).toContain('href="/providers/catalog-only"');
    expect(browserMarkup).not.toContain(">Connect<");
    expect(detailMarkup).toContain("Unavailable in this runtime");
    expect(detailMarkup).toContain(
      "Catalog Only remains visible for catalog reference, but connections and actions are unavailable in the current runtime.",
    );
    expect(detailMarkup).not.toContain("Save Connection");
    expect(detailMarkup).not.toContain("Host");
  });

  it("keeps stale catalog-only connections available to manage", () => {
    const markup = renderProvidersPage(
      {
        ...providerData,
        providers: [catalogOnlyProvider],
        connections: [{ service: "catalog-only", authType: "custom_credential", metadata: {} }],
        oauthConfigs: [],
      },
      "/providers/catalog-only",
    );

    expect(markup).toContain("Manage");
    expect(markup).not.toContain("Disconnect");
    expect(markup).not.toContain("Save Connection");
  });

  it("omits OAuth client warning badges in the provider browser cards", () => {
    const markup = renderProvidersPage({ ...providerData, oauthConfigs: [] }, "/providers");

    expect(markup).not.toContain("OAuth client required");
    expect(markup).toContain('href="/providers/gmail"');
    expect(markup).toContain("Not connected");
  });

  it("starts the provider browser with a 48 item visible limit", () => {
    const manyProviders = Array.from({ length: 50 }, (_, index) => ({
      ...noAuthProvider,
      service: `clock-${index}`,
      displayName: `Clock ${String(index).padStart(2, "0")}`,
    }));
    const markup = renderProvidersPage(
      { ...providerData, providers: manyProviders, connections: [], oauthConfigs: [] },
      "/providers",
    );

    expect(markup).toContain("Showing 48 / 50");
    expect(markup).toContain("Show more");
    expect(markup).toContain("Clock 47");
    expect(markup).not.toContain("Clock 48");
  });
});

describe("named provider connections", () => {
  const connections: AppData["connections"] = [
    {
      service: "gmail",
      connectionName: "default",
      authType: "oauth2",
      profile: { displayName: "personal@example.com" },
      metadata: {},
    },
    { service: "gmail", connectionName: "work", authType: "oauth2", metadata: {} },
  ];

  it("filters configurable records and formats safe labels", () => {
    expect(
      configurableConnectionsForProvider(
        [
          ...connections,
          { service: "gmail", connectionName: "virtual", authType: "oauth2", virtual: true, metadata: {} },
          { service: "slack", connectionName: "work", authType: "oauth2", metadata: {} },
        ],
        "gmail",
      ).map((connection) => connection.connectionName),
    ).toEqual(["default", "work"]);
    expect(connectionDisplayLabel(connections[0]!)).toBe("default · personal@example.com");
    expect(connectionDisplayLabel(connections[1]!)).toBe("work");
  });

  it("validates names before sending credentials", () => {
    expect(validateNewConnectionName("", connections)).toBe("required");
    expect(validateNewConnectionName("bad name", connections)).toBe("invalid");
    expect(validateNewConnectionName("work", connections)).toBe("duplicate");
    expect(validateNewConnectionName("team-2", connections)).toBeUndefined();
  });

  it("targets one encoded connection when disconnecting", () => {
    expect(connectionDeletePath("google/mail", "work team")).toBe(
      "/api/connections/google%2Fmail?connectionName=work%20team",
    );
  });

  it("includes the named connection in credential and OAuth requests", () => {
    expect(credentialConnectionRequestBody("api_key", "work", { apiKey: "secret" })).toEqual({
      authType: "api_key",
      connectionName: "work",
      values: { apiKey: "secret" },
    });
    expect(
      oauthAuthorizationRequestBody("gmail", "personal", undefined, [" custom ", "", "custom", "  "])
        .authorizationOptionIds,
    ).toEqual(["custom"]);
    expect(oauthAuthorizationRequestBody("gmail", "personal", undefined, ["", " "]).authorizationOptionIds).toEqual([]);
    expect(oauthAuthorizationRequestBody("gmail", "personal")).toEqual({
      service: "gmail",
      connectionName: "personal",
    });
    expect(
      oauthAuthorizationRequestBody("gmail", "work", {
        auth: {
          type: "oauth2",
          scopes: [],
          clientFields: [
            {
              key: "tenant",
              location: "extra",
              label: "Tenant",
              inputType: "text",
              required: true,
              secret: false,
            },
            {
              key: "appToken",
              label: "App token",
              inputType: "password",
              required: true,
              secret: true,
              location: "secretExtra",
            },
          ],
        },
        values: {
          clientId: "client-id",
          clientSecret: "client-secret",
          extraValues: { tenant: "common", appToken: "secret-token" },
        },
      }),
    ).toEqual({
      service: "gmail",
      connectionName: "work",
      clientId: "client-id",
      clientSecret: "client-secret",
      extra: { tenant: "common" },
      secretExtra: { appToken: "secret-token" },
    });
  });
});

describe("isProviderLocallyAvailable", () => {
  it("distinguishes catalog-only providers from providers with local actions", () => {
    expect(isProviderLocallyAvailable(catalogOnlyProvider)).toBe(false);
    expect(
      isProviderLocallyAvailable({
        ...catalogOnlyProvider,
        actions: [{ ...catalogOnlyProvider.actions[0]!, execution: executableActionExecution }],
      }),
    ).toBe(true);
  });
});

describe("providerBrowserResetKey", () => {
  it("changes when search, status, or category filters change", () => {
    expect(providerBrowserResetKey("gmail", "all", "all")).not.toBe(
      providerBrowserResetKey("gmail", "connected", "all"),
    );
    expect(providerBrowserResetKey("gmail", "all", "all")).not.toBe(providerBrowserResetKey("slack", "all", "all"));
    expect(providerBrowserResetKey("gmail", "all", "all")).not.toBe(
      providerBrowserResetKey("gmail", "all", "Communication"),
    );
  });
});

describe("createOAuthPopupFeatures", () => {
  it("creates centered OAuth popup window features", () => {
    expect(
      createOAuthPopupFeatures({
        screenX: 100,
        screenY: 50,
        outerWidth: 1200,
        outerHeight: 900,
      }),
    ).toBe("popup=yes,width=520,height=720,left=440,top=140,resizable=yes,scrollbars=yes,noopener,noreferrer");
  });
});

describe("startOAuthRefreshPolling", () => {
  it("refreshes once per second while the OAuth callback may complete", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();

    startOAuthRefreshPolling(refresh);
    vi.advanceTimersByTime(1_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(29_000);
    expect(refresh).toHaveBeenCalledTimes(30);
    vi.advanceTimersByTime(1_000);
    expect(refresh).toHaveBeenCalledTimes(30);
  });

  it("stops refreshing when cancelled", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();

    const stop = startOAuthRefreshPolling(refresh);
    vi.advanceTimersByTime(1_000);
    stop();
    vi.advanceTimersByTime(5_000);

    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

const oauthProvider: ProviderDefinition = {
  service: "gmail",
  displayName: "Gmail",
  categories: ["Productivity"],
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      scopes: ["email"],
    },
  ],
  actions: [],
};

const noAuthProvider: ProviderDefinition = {
  service: "clock",
  displayName: "Clock",
  categories: ["Utility"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  actions: [],
};

const catalogOnlyActionExecution = {
  locallyExecutable: false,
  catalogOnly: true,
  requiredAuthTypes: ["custom_credential"],
  noAuthRunnable: false,
  needsCredential: true,
};

const executableActionExecution = {
  ...catalogOnlyActionExecution,
  locallyExecutable: true,
  catalogOnly: false,
};

const catalogOnlyProvider: ProviderDefinition = {
  service: "catalog-only",
  displayName: "Catalog Only",
  categories: ["Developer Tools"],
  authTypes: ["custom_credential"],
  auth: [
    {
      type: "custom_credential",
      fields: [
        {
          key: "host",
          label: "Host",
          inputType: "text",
          required: true,
          secret: false,
        },
      ],
    },
  ],
  actions: [
    {
      id: "catalog-only.query",
      service: "catalog-only",
      name: "query",
      description: "Query the provider.",
      requiredScopes: [],
      inputSchema: {},
      outputSchema: {},
      execution: catalogOnlyActionExecution,
    },
  ],
};

const providerData: AppData = {
  providers: [oauthProvider],
  connections: [],
  oauthConfigs: [{ service: "gmail", configured: true, clientId: "gmail-client-id" }],
  runtimeTokens: [],
  runs: [],
};

it("shows the selected Google client beside new connection permissions with one settings action", () => {
  const config = {
    ...providerData.oauthConfigs[0]!,
    clientRef: "work",
    clientOptions: [
      {
        id: "work",
        name: "Workspace app",
        clientId: "gmail-client-id",
        services: ["gmail"],
        expectedRedirectUri: "http://localhost:3000/oauth/callback",
      },
    ],
  };
  const markup = renderProvidersPage({ ...providerData, oauthConfigs: [config] }, "/providers/gmail");
  expect(markup).toContain("Workspace app");
  expect(markup).toContain('data-scopes="true"');
  expect(markup.match(/Authorization settings/gi)).toHaveLength(1);
});

it.each(["local", "saas"])("submits the displayed scopes only for local OAuth: %s", async (source) => {
  const scopes = [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.labels",
    "https://www.googleapis.com/auth/gmail.settings.basic",
  ];
  const requiredScopes = ["openid", "email"];
  const remote = source == "saas";
  const data: AppData = {
    ...providerData,
    providers: [{ ...oauthProvider, auth: [{ type: "oauth2", scopes, requiredScopes }] }],
    connections: [],
    oauthConfigs: [
      {
        service: "gmail",
        configured: true,
        clientId: "client",
        requestedScopes: scopes,
        effectiveScopes: scopes,
        oauthSource:
          source == "local"
            ? { mode: "local" }
            : {
                mode: "saas",
                managedProjectId: "project",
                projectId: "remote",
                providerConfigId: "config",
              },
      },
    ],
  };
  connectionForm.submit = undefined;
  vi.mocked(apiPost).mockClear();
  const markup = renderProvidersPage(data, "/providers/gmail");
  if (!remote) for (const scope of [...scopes, ...requiredScopes]) expect(markup).toContain(scope);
  expect(connectionForm.submit).toBeDefined();
  connectionForm.submit!({ preventDefault() {} });
  await Promise.resolve();
  expect(apiPost).toHaveBeenCalledOnce();
  const [path, body] = vi.mocked(apiPost).mock.calls[0]!;
  expect(path).toBe(source == "local" ? "/api/oauth/authorizations" : "/api/oauth/connection-requests");
  expect(JSON.parse(JSON.stringify(body))).toEqual({
    service: "gmail",
    connectionName: "default",
    authorizationOptionIds: remote ? undefined : [...scopes, ...requiredScopes],
  });
});

function renderProvidersPage(data: AppData, initialEntry: string): string {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n: createAppI18n("en") },
      createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: "/providers",
            element: createElement(ProvidersPage, { data, onRefresh() {} }),
          }),
          createElement(Route, {
            path: "/providers/:service",
            element: createElement(ProvidersPage, { data, onRefresh() {} }),
          }),
        ),
      ),
    ),
  );
}

describe("oauthConfigForProvider", () => {
  it("finds the saved OAuth config for the selected provider", () => {
    expect(
      oauthConfigForProvider(
        [
          { service: "github", configured: true, clientId: "github-client-id" },
          { service: "gmail", configured: true, clientId: "gmail-client-id" },
        ],
        "gmail",
      ),
    ).toMatchObject({
      service: "gmail",
      clientId: "gmail-client-id",
    });
  });

  it("keeps unconfigured summaries so provider capabilities remain available", () => {
    expect(
      oauthConfigForProvider(
        [{ service: "gmail", configured: false, customClientAvailable: true, clientId: null }],
        "gmail",
      ),
    ).toMatchObject({ service: "gmail", configured: false, customClientAvailable: true });
  });
});

it("keeps authorization settings accessible when the provider uses cloud OAuth", () => {
  const markup = renderProvidersPage(
    {
      ...providerData,
      oauthConfigs: [
        {
          service: "gmail",
          configured: false,
          clientId: null,
          oauthSource: { mode: "saas", managedProjectId: "managed", projectId: "project", providerConfigId: "config" },
        },
      ],
    },
    "/providers/gmail",
  );
  expect(markup).toContain("Authorization settings");
  expect(markup).toContain("Connect Gmail");
  expect(markup).not.toContain("Configure Default App");
});
