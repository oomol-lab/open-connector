import type { ProviderDefinition } from "./model";

import { I18nProvider } from "@embra/i18n/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppI18n } from "./i18n";
import {
  App,
  loadConsoleBootstrap,
  loadRuntimeData,
  nextAuthLoadState,
  nextLogoutState,
  requiredCatalogMode,
  subscribeToOAuthCompletions,
  UnlockView,
} from "./ui";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("App", () => {
  it("does not render the console shell before the initial auth check finishes", () => {
    const markup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { i18n: createAppI18n("en") },
        createElement(MemoryRouter, { initialEntries: ["/"] }, createElement(App)),
      ),
    );

    expect(markup).not.toContain("app-shell");
    expect(markup).toContain("Loading runtime data");
  });

  it("does not reserve empty error space before loading starts", () => {
    const markup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { i18n: createAppI18n("en") },
        createElement(UnlockView, {
          loading: false,
          message: null,
          theme: "light",
          onThemeChange: () => {},
          onUnlock: () => {},
        }),
      ),
    );

    expect(markup).not.toContain("unlock-status");
    expect(markup).toContain("unlock-button-spinner idle");
  });

  it("marks the unlock button loading state separately from disabled state", () => {
    const markup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { i18n: createAppI18n("en") },
        createElement(UnlockView, {
          loading: true,
          message: null,
          theme: "light",
          onThemeChange: () => {},
          onUnlock: () => {},
        }),
      ),
    );

    expect(markup).toContain('data-loading="true"');
    expect(markup).toContain('aria-busy="true"');
  });
});

describe("nextLogoutState", () => {
  it("keeps the current auth state when logout fails", () => {
    const state = {
      authSession: { adminAuthConfigured: true, authenticated: true },
    };

    expect(nextLogoutState(state, false)).toBe(state);
  });

  it("clears the current auth state when logout succeeds", () => {
    expect(
      nextLogoutState(
        {
          authSession: { adminAuthConfigured: true, authenticated: true },
        },
        true,
      ),
    ).toEqual({
      authSession: { adminAuthConfigured: true, authenticated: false },
    });
  });
});

describe("nextAuthLoadState", () => {
  it("clears the pending unlock token after the session is authenticated", () => {
    expect(
      nextAuthLoadState(
        {
          pendingUnlockToken: "local-token",
          authSession: { adminAuthConfigured: true, authenticated: false },
          locked: true,
        },
        { adminAuthConfigured: true, authenticated: true },
      ),
    ).toEqual({
      pendingUnlockToken: "",
      authSession: { adminAuthConfigured: true, authenticated: true },
      locked: false,
    });
  });

  it("keeps the console locked while an unlock token is rejected", () => {
    expect(
      nextAuthLoadState(
        {
          pendingUnlockToken: "wrong-token",
          authSession: { adminAuthConfigured: true, authenticated: false },
          locked: true,
        },
        { adminAuthConfigured: true, authenticated: false },
      ),
    ).toEqual({
      pendingUnlockToken: "wrong-token",
      authSession: { adminAuthConfigured: true, authenticated: false },
      locked: true,
    });
  });
});

describe("subscribeToOAuthCompletions", () => {
  it("refreshes when the OAuth callback broadcasts completion", () => {
    const addEventListener = vi.fn();
    class FakeBroadcastChannel {
      static instance: FakeBroadcastChannel | undefined;
      private listener: ((event: MessageEvent) => void) | undefined;
      closed = false;

      constructor(readonly name: string) {
        FakeBroadcastChannel.instance = this;
      }

      addEventListener(type: string, listener: (event: MessageEvent) => void): void {
        if (type === "message") {
          this.listener = listener;
        }
      }

      close(): void {
        this.closed = true;
      }

      emit(data: unknown): void {
        this.listener?.({ data } as MessageEvent);
      }
    }
    vi.stubGlobal("addEventListener", addEventListener);
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    const refresh = vi.fn();

    const unsubscribe = subscribeToOAuthCompletions(refresh);
    FakeBroadcastChannel.instance?.emit({ type: "oauth.completed", service: "gmail" });

    expect(FakeBroadcastChannel.instance?.name).toBe("oomol-connect-oauth");
    expect(addEventListener).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledWith({ type: "oauth.completed", service: "gmail" });
    unsubscribe();
    expect(FakeBroadcastChannel.instance?.closed).toBe(true);
  });
});

describe("loadRuntimeData", () => {
  it("uses the unlock token only when reading the auth session", async () => {
    const calls: Array<{ path: string; headers: Headers }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ path: String(path), headers: new Headers(init?.headers) });
        if (path === "/api/auth/session") {
          return Response.json({ adminAuthConfigured: true, authenticated: true });
        }
        if (path === "/api/runs") {
          return Response.json({ items: [], nextCursor: null });
        }
        if (path === "/api/runtime-policy") {
          const rules = { allowedActions: [], blockedActions: [], allowedProxies: [], blockedProxies: [] };
          return Response.json({ deployment: rules, runtime: rules });
        }
        return Response.json([]);
      }),
    );

    await loadRuntimeData("local-token");

    expect(calls.map((call) => call.path)).toEqual([
      "/api/auth/session",
      "/api/providers?locale=en",
      "/api/connections",
      "/api/oauth/configs",
      "/api/runtime-tokens",
      "/api/runtime-policy",
      "/api/runs",
      "/api/marketplace",
      "/api/provider-preferences",
    ]);
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer local-token");
    for (const call of calls.slice(1)) {
      expect(call.headers.get("authorization")).toBeNull();
    }
  });

  it("skips fetching /api/providers when cachedProviders is an empty array", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: RequestInfo | URL) => {
        calls.push(String(path));
        if (path === "/api/auth/session") {
          return Response.json({ adminAuthConfigured: true, authenticated: true });
        }
        if (path === "/api/runs") {
          return Response.json({ items: [], nextCursor: null });
        }
        if (path === "/api/runtime-policy") {
          const rules = { allowedActions: [], blockedActions: [], allowedProxies: [], blockedProxies: [] };
          return Response.json({ deployment: rules, runtime: rules });
        }
        return Response.json([]);
      }),
    );

    const result = await loadRuntimeData("", { locale: "en", providers: [] });

    expect(calls).not.toContain("/api/providers?locale=en");
    expect(result.data.providers).toEqual([]);
  });

  it("reloads metadata for a new language and reuses only a matching language cache", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (path: RequestInfo | URL) => {
      calls.push(String(path));
      if (path === "/api/auth/session") return Response.json({ authenticated: true });
      if (path === "/api/providers?locale=zh-CN")
        return Response.json([{ service: "tencent_meeting_mcp", displayName: "腾讯会议 MCP", setup: [] }]);
      if (path === "/api/providers?locale=en")
        return Response.json([{ service: "tencent_meeting_mcp", displayName: "Tencent Meeting MCP", setup: [] }]);
      if (path === "/api/runs") return Response.json({ items: [], nextCursor: null });
      return Response.json([]);
    });
    const chinese = await loadRuntimeData("", { locale: "en", providers: [] }, "zh-CN");
    expect(chinese.data.providers[0]?.displayName).toBe("腾讯会议 MCP");
    const cache = { locale: "zh-CN" as const, providers: chinese.data.providers };
    expect((await loadRuntimeData("", cache, "zh-CN")).data.providers).toBe(cache.providers);
    const english = await loadRuntimeData("", cache, "en");
    expect(english.data.providers[0]?.displayName).toBe("Tencent Meeting MCP");
    expect(calls.filter((path) => path.startsWith("/api/providers"))).toEqual([
      "/api/providers?locale=zh-CN",
      "/api/providers?locale=en",
    ]);
  });

  it("does not cache catalog when initial session is unauthenticated and fetches catalog on unlock", async () => {
    const calls: string[] = [];
    let sessionAuthenticated = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: RequestInfo | URL) => {
        calls.push(String(path));
        if (path === "/api/auth/session") {
          return Response.json({ adminAuthConfigured: true, authenticated: sessionAuthenticated });
        }
        if (path === "/api/providers?locale=en") {
          return Response.json([
            {
              service: "example",
              displayName: "Example",
              auth: [{ type: "api_key", label: "Raw metadata" }],
              setup: [
                {
                  type: "api_key",
                  fields: [
                    { key: "apiKey", label: "Provider token", inputType: "password", required: true, secret: true },
                  ],
                },
              ],
            },
          ]);
        }
        if (path === "/api/runs") {
          return Response.json({ items: [], nextCursor: null });
        }
        if (path === "/api/runtime-policy") {
          const rules = { allowedActions: [], blockedActions: [], allowedProxies: [], blockedProxies: [] };
          return Response.json({ deployment: rules, runtime: rules });
        }
        return Response.json([]);
      }),
    );

    // Initial unauthenticated load (simulating useEffect in App)
    let cachedProviders: ProviderDefinition[] | undefined = undefined;
    const initialResult = await loadRuntimeData("", cachedProviders && { locale: "en", providers: cachedProviders });
    if (initialResult.authSession.authenticated) {
      cachedProviders = initialResult.data.providers;
    } else {
      cachedProviders = undefined;
    }

    expect(initialResult.authSession.authenticated).toBe(false);
    expect(initialResult.data.providers).toEqual([]);
    expect(cachedProviders).toBeUndefined();

    // User unlocks with valid token
    sessionAuthenticated = true;
    const unlockResult = await loadRuntimeData(
      "valid-token",
      cachedProviders && { locale: "en", providers: cachedProviders },
    );
    if (unlockResult.authSession.authenticated) {
      cachedProviders = unlockResult.data.providers;
    }

    expect(calls).toContain("/api/providers?locale=en");
    expect(unlockResult.data.providers).toMatchObject([
      {
        service: "example",
        displayName: "Example",
        auth: [{ type: "api_key", fields: [{ key: "apiKey", label: "Provider token" }] }],
      },
    ]);
    expect(cachedProviders).toMatchObject([
      {
        service: "example",
        displayName: "Example",
        auth: [{ type: "api_key", fields: [{ key: "apiKey", label: "Provider token" }] }],
      },
    ]);
  });
});

describe("requiredCatalogMode", () => {
  it("skips the provider catalog on catalog-independent routes", () => {
    expect(requiredCatalogMode("/vault")).toBe("none");
    expect(requiredCatalogMode("/runs")).toBe("none");
    expect(requiredCatalogMode("/oauth-clients")).toBe("none");
    expect(requiredCatalogMode("/resources")).toBe("none");
  });

  it("uses summary mode on overview, providers, and oauth-apps and full mode on actions/access/onekey", () => {
    expect(requiredCatalogMode("/overview")).toBe("summary");
    expect(requiredCatalogMode("/providers")).toBe("summary");
    expect(requiredCatalogMode("/providers/github")).toBe("summary");
    expect(requiredCatalogMode("/oauth-apps")).toBe("summary");
    expect(requiredCatalogMode("/providers", "?onekey=1")).toBe("full");
    expect(requiredCatalogMode("/actions")).toBe("full");
    expect(requiredCatalogMode("/access")).toBe("full");
  });
});

describe("loadConsoleBootstrap", () => {
  it("loads /api/bootstrap alone without touching /api/providers when catalogMode is none", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: RequestInfo | URL) => {
        calls.push(String(path));
        return Response.json({
          authSession: { adminAuthConfigured: false, authenticated: true },
          connections: [],
          oauthConfigs: [],
          runtimeTokens: [],
          runs: [],
          providerPreferences: [],
        });
      }),
    );

    const result = await loadConsoleBootstrap("", undefined, "en", "none");

    expect(calls).toEqual(["/api/bootstrap"]);
    expect(result.authSession.authenticated).toBe(true);
    expect(result.data.providers).toEqual([]);
  });

  it("overlaps /api/bootstrap and /api/providers?view=summary in parallel", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: RequestInfo | URL) => {
        calls.push(String(path));
        if (String(path).startsWith("/api/providers")) {
          return Response.json([{ service: "github", displayName: "GitHub", setup: [], actions: [] }]);
        }
        return Response.json({
          authSession: { adminAuthConfigured: false, authenticated: true },
          connections: [],
          oauthConfigs: [],
          runtimeTokens: [],
          runs: [],
          providerPreferences: [],
        });
      }),
    );

    const result = await loadConsoleBootstrap("", undefined, "en", "summary");

    expect(calls).toEqual(["/api/providers?locale=en&view=summary", "/api/bootstrap"]);
    expect(result.catalogMode).toBe("summary");
    expect(result.data.providers).toHaveLength(1);
  });

  it("revalidates a catalog restored from the browser snapshot and keeps it on 304", async () => {
    const requests: { path: string; etag: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ path: String(path), etag: new Headers(init?.headers).get("if-none-match") });
        if (String(path).startsWith("/api/providers")) {
          return new Response(null, { status: 304 });
        }
        return Response.json({ authSession: { adminAuthConfigured: true, authenticated: true } });
      }),
    );
    const providers = [{ service: "github", displayName: "GitHub", auth: [], actions: [] }] as never;

    const result = await loadConsoleBootstrap(
      "",
      { locale: "en", mode: "summary", etag: 'W/"v1"', stale: true, providers },
      "en",
      "summary",
    );

    expect(requests).toEqual([
      { path: "/api/providers?locale=en&view=summary", etag: 'W/"v1"' },
      { path: "/api/bootstrap", etag: null },
    ]);
    expect(result.data.providers).toBe(providers);
    expect(result.catalogChanged).toBe(false);
    expect(result.catalogEtag).toBe('W/"v1"');
  });

  it("does not ask for a catalog already confirmed in this page load", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: RequestInfo | URL) => {
        calls.push(String(path));
        return Response.json({ authSession: { adminAuthConfigured: true, authenticated: true } });
      }),
    );

    await loadConsoleBootstrap("", { locale: "en", mode: "summary", providers: [] }, "en", "summary");

    expect(calls).toEqual(["/api/bootstrap"]);
  });
});
