import type { AppLang } from "./i18n-runtime";
import type {
  MarketplaceState,
  ProviderPreference,
  AppData,
  ConnectionRecord,
  OAuthConfig,
  ProviderDefinition,
  RunLogPage,
  RuntimePolicyState,
  RuntimeTokenSummary,
} from "./model";
import type { ThemeMode } from "./theme";
import type { ComponentType, ReactNode, SubmitEvent } from "react";

import { useI18n, useLang, useTranslate } from "@embra/i18n/react";
import {
  Activity,
  BookOpen,
  Cable,
  Fingerprint,
  Home,
  KeyRound,
  Loader2,
  Lock,
  Monitor,
  Moon,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
  TerminalSquare,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation } from "react-router";
import { ApiError, apiGet, apiGetIfChanged, apiPost } from "./api";
import oomolConnectLogoUrl from "./assets/oomol-connect-logo.png";
import { normalizeGatewayUrl } from "./client-onboarding";
import { clearConsoleSnapshot, readConsoleSnapshot, writeConsoleCatalog, writeConsoleState } from "./console-snapshot";
import { persistLang, supportedLangs } from "./i18n-runtime";
import { emptyData } from "./model";
import { InlineError, StatusDot } from "./shared-ui";
import { useThemeMode } from "./theme";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Toaster } from "@/components/ui/sonner";

interface LazyRoute<P> {
  Component: ComponentType<P>;
  preload(): Promise<void>;
}

/**
 * Code-split route wrapper that renders synchronously once preloaded, avoiding
 * React 19's 300ms Suspense fallback throttle when a route chunk finished
 * loading alongside `/api/bootstrap`.
 */
function createLazyRoute<P extends object>(loader: () => Promise<ComponentType<P>>): LazyRoute<P> {
  let resolved: ComponentType<P> | undefined;
  let pending: Promise<{ default: ComponentType<P> }> | undefined;
  const load = (): Promise<{ default: ComponentType<P> }> => {
    pending ??= loader().then((component) => {
      resolved = component;
      return { default: component };
    });
    return pending;
  };
  const Lazy = lazy(load);
  const Component = (props: P): ReactNode => {
    if (resolved) {
      const Resolved = resolved;
      return <Resolved {...props} />;
    }
    return <Lazy {...props} />;
  };
  return {
    Component,
    preload: () => load().then(() => undefined),
  };
}

const routeModules = {
  "access": createLazyRoute(() => import("./access-page").then((module) => module.AccessPage)),
  "actions": createLazyRoute(() => import("./actions-page").then((module) => module.ActionsPage)),
  "oauth-apps": createLazyRoute(() => import("./oauth-apps-page").then((module) => module.OAuthAppsPage)),
  "oauth-clients": createLazyRoute(() => import("./oauth-clients-page").then((module) => module.OAuthClientsPage)),
  "overview": createLazyRoute(() => import("./overview-page").then((module) => module.OverviewPage)),
  "providers": createLazyRoute(() => import("./providers-page").then((module) => module.ProvidersPage)),
  "resources": createLazyRoute(() => import("./resources-page").then((module) => module.ResourcesPage)),
  "runs": createLazyRoute(() => import("./runs-page").then((module) => module.RunsPage)),
  "vault": createLazyRoute(() => import("./vault-page").then((module) => module.VaultPage)),
} as const;

const AccessPage = routeModules.access.Component;
const ActionsPage = routeModules.actions.Component;
const OAuthAppsPage = routeModules["oauth-apps"].Component;
const OAuthClientsPage = routeModules["oauth-clients"].Component;
const OverviewPage = routeModules.overview.Component;
const ProvidersPage = routeModules.providers.Component;
const ResourcesPage = routeModules.resources.Component;
const RunsPage = routeModules.runs.Component;
const VaultPage = routeModules.vault.Component;

function preloadRouteChunk(pathname: string): Promise<void> {
  const section = pathname.split("/").filter(Boolean)[0] ?? "overview";
  const key = section === "marketplace" ? "providers" : section;
  if (key in routeModules) {
    return routeModules[key as keyof typeof routeModules].preload();
  }
  return routeModules.overview.preload();
}

const navItems = [
  { path: "/overview", labelKey: "nav.overview", icon: Home },
  { path: "/providers", labelKey: "nav.providers", icon: Cable },
  { path: "/oauth-apps", labelKey: "nav.oauthApps", icon: Fingerprint },
  { path: "/oauth-clients", labelKey: "nav.oauthClients", icon: ShieldCheck },
  { path: "/actions", labelKey: "nav.actions", icon: TerminalSquare },
  { path: "/runs", labelKey: "nav.runs", icon: Activity },
  { path: "/access", labelKey: "nav.access", icon: KeyRound },
  { path: "/vault", labelKey: "nav.vault", icon: Lock },
  { path: "/resources", labelKey: "nav.docs", icon: BookOpen },
] as const;

const oauthCompletionChannelName = "oomol-connect-oauth";
const oauthCompletedType = "oauth.completed";

const themeOptions = [
  { value: "auto", labelKey: "shell.themeMode.auto", icon: Monitor },
  { value: "light", labelKey: "shell.themeMode.light", icon: Sun },
  { value: "dark", labelKey: "shell.themeMode.dark", icon: Moon },
] as const;

export interface AuthSession {
  adminAuthConfigured: boolean;
  authenticated: boolean;
}

export interface OAuthCompletionMessage {
  type: typeof oauthCompletedType;
  service: string;
}

export function subscribeToOAuthCompletions(onComplete: (message: OAuthCompletionMessage) => void): () => void {
  const handleMessage = (event: MessageEvent<unknown>): void => {
    if (isOAuthCompletionMessage(event.data)) {
      onComplete(event.data);
    }
  };

  if (typeof BroadcastChannel === "undefined") {
    return () => {};
  }

  const channel = new BroadcastChannel(oauthCompletionChannelName);
  channel.addEventListener("message", handleMessage);
  return () => channel.close();
}

function isOAuthCompletionMessage(value: unknown): value is OAuthCompletionMessage {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const message = value as { type?: unknown; service?: unknown };
  return message.type === oauthCompletedType && typeof message.service === "string";
}

export interface LogoutState {
  authSession: AuthSession;
}

export function nextLogoutState(state: LogoutState, succeeded: boolean): LogoutState {
  return succeeded
    ? {
        authSession: { ...state.authSession, authenticated: false },
      }
    : state;
}

export interface AuthLoadState {
  pendingUnlockToken: string;
  authSession: AuthSession;
  locked: boolean;
}

export function nextAuthLoadState(state: AuthLoadState, session: AuthSession): AuthLoadState {
  return {
    pendingUnlockToken: session.authenticated ? "" : state.pendingUnlockToken,
    authSession: session,
    locked: !session.authenticated,
  };
}

export type CatalogLoadMode = "none" | "summary" | "full";

export interface CachedProviderCatalog {
  locale: AppLang;
  mode?: Exclude<CatalogLoadMode, "none">;
  providers: ProviderDefinition[];
  /** Validator the server sent with this copy; lets a revalidation come back as an empty 304. */
  etag?: string;
  /** Restored from the browser snapshot and not yet confirmed against the server in this page load. */
  stale?: boolean;
}

export interface RuntimeLoadResult {
  authSession: AuthSession;
  data: AppData;
  catalogMode?: Exclude<CatalogLoadMode, "none">;
  catalogEtag?: string;
  /** The catalog body was downloaded in this load rather than reused, so it is worth storing again. */
  catalogChanged?: boolean;
}

interface BootstrapResponse {
  authSession: AuthSession;
  connections?: ConnectionRecord[];
  oauthConfigs?: OAuthConfig[];
  runtimeTokens?: RuntimeTokenSummary[];
  runtimePolicy?: RuntimePolicyState;
  runs?: AppData["runs"];
  runsNextCursor?: string;
  marketplace?: MarketplaceState;
  providerPreferences?: ProviderPreference[];
}

/** Determine the minimum provider catalog granularity needed by the active route. */
export function requiredCatalogMode(pathname: string, search = ""): CatalogLoadMode {
  const section = pathname.split("/").filter(Boolean)[0] ?? "overview";
  if (section === "vault" || section === "runs" || section === "oauth-clients" || section === "resources") {
    return "none";
  }
  if (section === "actions" || section === "access" || section === "marketplace") {
    return "full";
  }
  if (section === "providers") {
    const params = new URLSearchParams(search);
    if (params.get("onekey") || params.get("features") === "1") {
      return "full";
    }
    return "summary";
  }
  return "summary";
}

function catalogSatisfies(
  cached: CachedProviderCatalog | undefined,
  locale: AppLang,
  required: CatalogLoadMode,
): boolean {
  if (required === "none") return true;
  if (!cached || cached.locale !== locale) return false;
  const cachedMode = cached.mode ?? "full";
  return required === "summary" || cachedMode === "full";
}

interface FetchedCatalog {
  providers: ProviderDefinition[];
  etag?: string;
  changed: boolean;
}

/** Fetch one catalog view. A `known` copy of the same view and language is revalidated instead of re-downloaded. */
async function fetchProviderCatalog(
  locale: AppLang,
  mode: Exclude<CatalogLoadMode, "none">,
  known?: CachedProviderCatalog,
): Promise<FetchedCatalog> {
  const query =
    mode === "summary"
      ? `/api/providers?locale=${encodeURIComponent(locale)}&view=summary`
      : `/api/providers?locale=${encodeURIComponent(locale)}`;
  const reusable = known && known.locale === locale && (known.mode ?? "full") === mode ? known : undefined;
  const result = await apiGetIfChanged<(ProviderDefinition & { setup: ProviderDefinition["auth"] })[]>(
    query,
    reusable?.etag,
  );
  if (!result) {
    return { providers: reusable?.providers ?? [], etag: reusable?.etag, changed: false };
  }
  return {
    providers: result.value.map(({ setup, ...provider }) => ({ ...provider, auth: setup })),
    etag: result.etag,
    changed: true,
  };
}

/**
 * Fast console startup loader: fetches auth session + all mutable state in a
 * single `/api/bootstrap` round-trip and overlaps only the catalog view needed
 * by the active route (skipping the catalog entirely on `/vault`, `/runs`, etc.).
 */
export async function loadConsoleBootstrap(
  unlockToken: string,
  cachedCatalog: CachedProviderCatalog | undefined,
  locale: AppLang,
  catalogMode: CatalogLoadMode,
): Promise<RuntimeLoadResult> {
  const reuseCached = cachedCatalog && cachedCatalog.locale === locale ? cachedCatalog : undefined;
  const satisfied = catalogSatisfies(cachedCatalog, locale, catalogMode);
  // A copy restored from the browser snapshot is good enough to paint, but is confirmed once per page load.
  const needsCatalog = !satisfied || (catalogMode !== "none" && reuseCached?.stale === true);
  const targetMode: Exclude<CatalogLoadMode, "none"> | undefined =
    catalogMode === "none" ? undefined : satisfied ? (reuseCached?.mode ?? "full") : catalogMode;

  let bootstrap: BootstrapResponse;
  let providers: ProviderDefinition[] = reuseCached?.providers ?? [];
  let resolvedMode = reuseCached ? (reuseCached.mode ?? "full") : undefined;
  let catalogEtag = reuseCached?.etag;
  let catalogChanged = false;

  if (!unlockToken.trim() && needsCatalog && targetMode) {
    // Overlap bootstrap + route-scoped catalog fetch in one network wave;
    // ignore an unauthenticated catalog 401 when the console is locked.
    const catalogPromise = fetchProviderCatalog(locale, targetMode, reuseCached).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    bootstrap = await apiGet<BootstrapResponse>("/api/bootstrap");
    if (!bootstrap.authSession.authenticated) {
      return { authSession: bootstrap.authSession, data: emptyData };
    }
    const catalogResult = await catalogPromise;
    if (!catalogResult.ok) {
      throw catalogResult.error;
    }
    ({ providers, etag: catalogEtag, changed: catalogChanged } = catalogResult.value);
    resolvedMode = targetMode;
  } else {
    bootstrap = await apiGet<BootstrapResponse>("/api/bootstrap", unlockToken);
    if (!bootstrap.authSession.authenticated) {
      return { authSession: bootstrap.authSession, data: emptyData };
    }
    if (needsCatalog && targetMode) {
      ({
        providers,
        etag: catalogEtag,
        changed: catalogChanged,
      } = await fetchProviderCatalog(locale, targetMode, reuseCached));
      resolvedMode = targetMode;
    }
  }

  return {
    authSession: bootstrap.authSession,
    catalogMode: resolvedMode,
    catalogEtag,
    catalogChanged,
    data: {
      providers,
      connections: bootstrap.connections ?? [],
      oauthConfigs: bootstrap.oauthConfigs ?? [],
      runtimeTokens: bootstrap.runtimeTokens ?? [],
      runtimePolicy: bootstrap.runtimePolicy ?? emptyData.runtimePolicy,
      runs: bootstrap.runs ?? [],
      runsNextCursor: bootstrap.runsNextCursor,
      marketplace: bootstrap.marketplace,
      providerPreferences: bootstrap.providerPreferences ?? [],
    },
  };
}

/**
 * Loads dashboard state.
 *
 * The provider catalog is generated at build time and cannot change while the
 * server runs, so `cachedCatalog` lets same-language refreshes skip re-downloading it and
 * re-fetch only mutable data.
 */
export async function loadRuntimeData(
  unlockToken: string,
  cachedCatalog?: CachedProviderCatalog,
  locale: AppLang = "en",
): Promise<RuntimeLoadResult> {
  const authSession = await apiGet<AuthSession>("/api/auth/session", unlockToken);
  if (!authSession.authenticated) {
    return { authSession, data: emptyData };
  }

  const catalogRequest =
    cachedCatalog?.locale === locale
      ? Promise.resolve(cachedCatalog.providers)
      : fetchProviderCatalog(locale, "full").then((catalog) => catalog.providers);

  const [
    providers,
    connections,
    oauthConfigs,
    runtimeTokens,
    runtimePolicy,
    runPage,
    marketplace,
    providerPreferences,
  ] = await Promise.all([
    catalogRequest,
    apiGet<ConnectionRecord[]>("/api/connections"),
    apiGet<OAuthConfig[]>("/api/oauth/configs"),
    apiGet<RuntimeTokenSummary[]>("/api/runtime-tokens"),
    apiGet<RuntimePolicyState>("/api/runtime-policy"),
    apiGet<RunLogPage>("/api/runs"),
    apiGet<MarketplaceState>("/api/marketplace"),
    apiGet<ProviderPreference[]>("/api/provider-preferences"),
  ]);

  return {
    authSession,
    data: {
      providers,
      connections,
      oauthConfigs,
      runtimeTokens,
      runtimePolicy,
      runs: runPage.items,
      runsNextCursor: runPage.nextCursor,
      marketplace,
      providerPreferences,
    },
  };
}

export function App(): ReactNode {
  const t = useTranslate();
  const locale = useLang() as AppLang;
  const location = useLocation();
  const { theme, setTheme } = useThemeMode();
  const [data, setData] = useState<AppData>(emptyData);
  const [authSession, setAuthSession] = useState<AuthSession>({
    adminAuthConfigured: false,
    authenticated: true,
  });
  const pendingUnlockToken = useRef("");
  // Reuse immutable catalog metadata only for the language it was loaded in.
  const cachedProviders = useRef<CachedProviderCatalog | undefined>(undefined);
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [runtimeChecked, setRuntimeChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const routeCatalogMode = requiredCatalogMode(location.pathname, location.search);
  const initialRouteModeRef = useRef<CatalogLoadMode>(routeCatalogMode);
  initialRouteModeRef.current = routeCatalogMode;
  // The browser snapshot is consulted once, for the first load of the page.
  const snapshotConsulted = useRef(false);

  useEffect(
    () =>
      subscribeToOAuthCompletions(() => {
        setRefreshToken((value) => value + 1);
      }),
    [],
  );

  useEffect(() => {
    void preloadRouteChunk(location.pathname);
  }, [location.pathname]);

  useEffect(() => {
    let cancelled = false;
    const requestUnlockToken = pendingUnlockToken.current;
    setLoading(true);
    const routeChunk = preloadRouteChunk(location.pathname).catch(() => undefined);
    // Paint the last known console state at once, then let the network load below replace it.
    const restored =
      snapshotConsulted.current || requestUnlockToken.trim()
        ? Promise.resolve()
        : readConsoleSnapshot(locale, initialRouteModeRef.current).then((snapshot) => {
            if (cancelled || !snapshot) return;
            const catalog: CachedProviderCatalog | undefined = snapshot.catalog && { ...snapshot.catalog, stale: true };
            if (!catalogSatisfies(catalog, locale, initialRouteModeRef.current)) return;
            cachedProviders.current = catalog;
            setData({ ...snapshot.data, providers: catalog?.providers ?? [] });
            setAuthSession(snapshot.authSession);
            setRuntimeChecked(true);
          });
    snapshotConsulted.current = true;
    Promise.all([
      restored.then(() =>
        loadConsoleBootstrap(requestUnlockToken, cachedProviders.current, locale, initialRouteModeRef.current),
      ),
      routeChunk,
    ])
      .then(([{ authSession: session, data: nextData, catalogMode, catalogEtag, catalogChanged }]) => {
        if (!cancelled) {
          cachedProviders.current =
            session.authenticated && catalogMode
              ? { locale, mode: catalogMode, providers: nextData.providers, etag: catalogEtag }
              : undefined;
          if (session.authenticated) {
            writeConsoleState(session, nextData);
            if (catalogMode && catalogChanged) {
              writeConsoleCatalog({ locale, mode: catalogMode, etag: catalogEtag, providers: nextData.providers });
            }
          } else {
            void clearConsoleSnapshot();
          }
          const nextAuth = nextAuthLoadState(
            {
              pendingUnlockToken: pendingUnlockToken.current,
              authSession,
              locked,
            },
            session,
          );
          pendingUnlockToken.current = nextAuth.pendingUnlockToken;
          setData(nextData);
          setAuthSession(nextAuth.authSession);
          setLocked(nextAuth.locked);
          setError(session.authenticated ? null : requestUnlockToken.trim() ? t("shell.invalidUnlockToken") : null);
        }
      })
      .catch((caught: unknown) => {
        if (cancelled) {
          return;
        }
        if (caught instanceof ApiError && caught.status === 401) {
          void clearConsoleSnapshot();
          pendingUnlockToken.current = "";
          cachedProviders.current = undefined;
          setData(emptyData);
          setAuthSession({ adminAuthConfigured: true, authenticated: false });
          setLocked(true);
          setError(requestUnlockToken.trim() ? t("shell.invalidUnlockToken") : null);
          return;
        }
        setError(caught instanceof Error ? caught.message : t("shell.loadRuntimeFailed"));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setRuntimeChecked(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [refreshToken, t, locale]);

  // Upgrade the cached catalog on demand when navigating from a catalog-free route
  // (e.g. /vault) to a summary route (/providers) or full-action route (/actions).
  useEffect(() => {
    if (!runtimeChecked || locked || loading || routeCatalogMode === "none") {
      return;
    }
    const known = cachedProviders.current;
    const satisfied = catalogSatisfies(known, locale, routeCatalogMode);
    if (satisfied && !known?.stale) {
      return;
    }
    // A snapshot copy that already covers this route is only revalidated, in the view it was stored in.
    const mode = satisfied ? (known?.mode ?? "full") : routeCatalogMode;
    let cancelled = false;
    setCatalogLoading(true);
    fetchProviderCatalog(locale, mode, known)
      .then(({ providers, etag, changed }) => {
        if (cancelled) return;
        cachedProviders.current = { locale, mode, providers, etag };
        if (changed) {
          writeConsoleCatalog({ locale, mode, etag, providers });
          setData((current) => ({ ...current, providers }));
        }
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        if (caught instanceof ApiError && caught.status === 401) {
          void clearConsoleSnapshot();
          cachedProviders.current = undefined;
          setData(emptyData);
          setAuthSession({ adminAuthConfigured: true, authenticated: false });
          setLocked(true);
          return;
        }
        setError(caught instanceof Error ? caught.message : t("shell.loadRuntimeFailed"));
      })
      .finally(() => {
        if (!cancelled) {
          setCatalogLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [runtimeChecked, locked, loading, locale, routeCatalogMode, t]);

  function refresh(): void {
    setRefreshToken((value) => value + 1);
  }

  function unlock(token: string): void {
    pendingUnlockToken.current = token;
    setLoading(true);
    refresh();
  }

  function logout(): void {
    void clearConsoleSnapshot();
    void apiPost("/api/auth/logout", {})
      .then(() => {
        cachedProviders.current = undefined;
        setData(emptyData);
        const next = nextLogoutState({ authSession }, true);
        setAuthSession(next.authSession);
        setError(null);
        refresh();
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : t("shell.logoutFailed"));
      });
  }

  if (locked) {
    return <UnlockView loading={loading} message={error} theme={theme} onThemeChange={setTheme} onUnlock={unlock} />;
  }

  if (!runtimeChecked) {
    return <InitialLoadingView />;
  }

  return (
    <AppShell
      data={data}
      showLogout={authSession.adminAuthConfigured && authSession.authenticated}
      loading={loading || catalogLoading}
      error={error}
      theme={theme}
      onRefresh={refresh}
      onThemeChange={setTheme}
      onLogout={logout}
    />
  );
}

function InitialLoadingView(): ReactNode {
  const t = useTranslate();

  return (
    <main className="unlock-screen">
      <div className="loading-panel">
        <Loader2 className="spin" size={16} />
        {t("common.loadingRuntimeData")}
      </div>
    </main>
  );
}

function AppShell(props: {
  data: AppData;
  showLogout: boolean;
  loading: boolean;
  error: string | null;
  theme: ThemeMode;
  onRefresh(): void;
  onThemeChange(theme: ThemeMode): void;
  onLogout(): void;
}): ReactNode {
  const t = useTranslate();
  const location = useLocation();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [clientGatewayUrl, setClientGatewayUrl] = useState(() =>
    typeof window === "undefined" ? "http://localhost:3000" : window.location.origin,
  );
  const clientBaseUrl =
    normalizeGatewayUrl(clientGatewayUrl) ??
    (typeof window === "undefined" ? "http://localhost:3000" : window.location.origin);
  const connectionSettingsParams = new URLSearchParams(location.pathname === "/providers" ? location.search : "");
  connectionSettingsParams.set("onekey", "overview");
  connectionSettingsParams.delete("features");
  const connectionSettingsUrl = `/providers?${connectionSettingsParams}`;
  const heading = headingForPath(location.pathname);
  const section = location.pathname.split("/").filter(Boolean)[0];
  const isOverviewPage = heading === "overview";
  const isBrowserPage = section === "actions" || section === "runs";
  const isRunsPage = section === "runs";
  const mainClassName = [
    isBrowserPage ? "main main-browser" : "main",
    isOverviewPage ? "overview-main" : "",
    isRunsPage ? "runs-main" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const currentNavItem = navItems.find((item) => item.path === `/${section}`) ?? navItems[0];
  const CurrentNavIcon = currentNavItem.icon;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-mark" src={oomolConnectLogoUrl} alt="" />
          <div>
            <div className="brand-name">Open Connector</div>
            <div className="brand-subtitle">{t("brand.subtitle")}</div>
          </div>
        </div>

        <div className="sidebar-content">
          <nav className="sidebar-nav" aria-label={t("shell.primaryNav")}>
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.path}
                  className={({ isActive }) => (isActive ? "nav-item active" : "nav-item")}
                  to={item.path}
                >
                  <Icon size={16} />
                  <span>{t(item.labelKey)}</span>
                </NavLink>
              );
            })}
          </nav>
        </div>
      </aside>

      <div className={isBrowserPage ? "main-region main-region-browser" : "main-region"}>
        <header className="shell-header">
          <div className="shell-header-title">
            <CurrentNavIcon size={16} />
            <h1>{t(`shell.headings.${heading}.title`)}</h1>
          </div>
          <div className="shell-header-actions">
            {props.loading ? (
              <div className="loading-panel page-loading">
                <Loader2 className="spin" size={16} />
                {t("common.loadingRuntimeData")}
              </div>
            ) : null}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("shell.settings")}
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              title={t("shell.settings")}
              onClick={() => setSettingsOpen(true)}
            >
              <Settings size={18} aria-hidden="true" />
            </Button>
          </div>
          <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
            <DialogContent className="console-settings-panel translate-x-0 translate-y-0">
              <DialogHeader>
                <DialogTitle>{t("shell.settings")}</DialogTitle>
                <DialogDescription>{t("shell.settingsDescription")}</DialogDescription>
              </DialogHeader>
              <div className="console-settings-controls">
                <LanguageSelect />
                <ThemeControl theme={props.theme} onThemeChange={props.onThemeChange} />
              </div>
              <div className="console-settings-section">
                <Button asChild variant="outline">
                  <Link to={connectionSettingsUrl} onClick={() => setSettingsOpen(false)}>
                    <Cable size={15} aria-hidden="true" />
                    {t("providers.hostedAccess.restore")}
                  </Link>
                </Button>
                <p className="console-settings-feature-description">{t("shell.oomolKeyDescription")}</p>
              </div>
              <div className="console-settings-runtime">
                <div className="runtime-status">
                  <StatusDot ok={!props.error} />
                  <span>{props.error ? t("common.apiUnavailable") : t("common.runtimeReady")}</span>
                </div>
                <Button variant="outline" size="sm" onClick={props.onRefresh} disabled={props.loading}>
                  {props.loading ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}
                  {t("common.refresh")}
                </Button>
              </div>
              {props.showLogout ? (
                <Button variant="outline" onClick={props.onLogout}>
                  {t("shell.logout")}
                </Button>
              ) : null}
            </DialogContent>
          </Dialog>
        </header>

        <main className={mainClassName}>
          {props.error ? <InlineError message={props.error} /> : null}

          <Suspense
            fallback={
              <div className="loading-panel page-loading">
                <Loader2 className="spin" size={16} />
                {t("common.loadingRuntimeData")}
              </div>
            }
          >
            <Routes>
              <Route index element={<Navigate to="/overview" replace />} />
              <Route path="/overview" element={<OverviewPage data={props.data} onRefresh={props.onRefresh} />} />
              <Route path="/providers" element={<ProvidersPage data={props.data} onRefresh={props.onRefresh} />} />
              <Route path="/marketplace" element={<Navigate to="/providers?onekey=1" replace />} />
              <Route
                path="/providers/:service"
                element={<ProvidersPage data={props.data} onRefresh={props.onRefresh} />}
              />
              <Route path="/oauth-apps" element={<OAuthAppsPage data={props.data} onRefresh={props.onRefresh} />} />
              <Route path="/oauth-clients" element={<OAuthClientsPage />} />
              <Route
                path="/actions"
                element={<ActionsPage data={props.data} gatewayUrl={clientBaseUrl} onRefresh={props.onRefresh} />}
              />
              <Route
                path="/actions/:actionId"
                element={<ActionsPage data={props.data} gatewayUrl={clientBaseUrl} onRefresh={props.onRefresh} />}
              />
              <Route
                path="/runs"
                element={<RunsPage initialRuns={props.data.runs} nextCursor={props.data.runsNextCursor} />}
              />
              <Route
                path="/access"
                element={
                  <AccessPage
                    providers={props.data.providers}
                    connections={props.data.connections}
                    tokens={props.data.runtimeTokens}
                    policy={props.data.runtimePolicy ?? emptyData.runtimePolicy!}
                    onRefresh={props.onRefresh}
                  />
                }
              />
              <Route path="/vault" element={<VaultPage />} />
              <Route
                path="/resources"
                element={<ResourcesPage gatewayUrl={clientGatewayUrl} onGatewayUrlChange={setClientGatewayUrl} />}
              />
              <Route path="*" element={<Navigate to="/overview" replace />} />
            </Routes>
          </Suspense>
        </main>
      </div>
      <Toaster
        position="top-right"
        closeButton
        containerAriaLabel={t("shell.notifications")}
        toastOptions={{ closeButtonAriaLabel: t("common.close") }}
      />
    </div>
  );
}

export interface UnlockViewProps {
  loading: boolean;
  message: string | null;
  theme: ThemeMode;
  onThemeChange(theme: ThemeMode): void;
  onUnlock(token: string): void;
}

export function UnlockView(props: UnlockViewProps): ReactNode {
  const t = useTranslate();
  const [token, setToken] = useState("");

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    props.onUnlock(token.trim());
  }

  return (
    <main className="unlock-screen">
      <section className="unlock-panel">
        <div className="brand">
          <img className="brand-mark" src={oomolConnectLogoUrl} alt="" />
          <div>
            <div className="brand-name">Open Connector</div>
            <div className="brand-subtitle">{t("brand.adminAccess")}</div>
          </div>
        </div>
        <LanguageSelect />
        <ThemeControl theme={props.theme} onThemeChange={props.onThemeChange} />
        <form className="form-grid" onSubmit={submit}>
          <Label className="field">
            <span>{t("unlock.token")}</span>
            <Input
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoFocus
              autoComplete="current-password"
            />
          </Label>
          <Button
            className="unlock-submit"
            type="submit"
            data-loading={props.loading}
            aria-busy={props.loading}
            disabled={!token.trim() || props.loading}
          >
            <span className="unlock-button-slot">
              <Loader2
                className={props.loading ? "unlock-button-spinner spin" : "unlock-button-spinner idle"}
                size={16}
                aria-hidden="true"
              />
            </span>
            <span>{t("unlock.unlockConsole")}</span>
            <span className="unlock-button-slot" aria-hidden="true" />
          </Button>
        </form>
        {props.message ? (
          <div className="unlock-status" aria-live="polite">
            <InlineError message={props.message} />
          </div>
        ) : null}
      </section>
    </main>
  );
}

function ThemeControl(props: { theme: ThemeMode; onThemeChange(theme: ThemeMode): void }): ReactNode {
  const t = useTranslate();

  return (
    <div className="theme-control" aria-label={t("shell.theme")}>
      <span>{t("shell.theme")}</span>
      <div className="theme-segmented-control" role="radiogroup" aria-label={t("shell.theme")}>
        {themeOptions.map((item) => {
          const Icon = item.icon;
          const selected = props.theme === item.value;
          return (
            <button
              key={item.value}
              type="button"
              className={selected ? "theme-segment active" : "theme-segment"}
              role="radio"
              aria-checked={selected}
              aria-label={t(item.labelKey)}
              title={t(item.labelKey)}
              onClick={() => props.onThemeChange(item.value)}
            >
              <Icon size={14} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

function LanguageSelect(): ReactNode {
  const t = useTranslate();
  const i18n = useI18n();
  const lang = useLang() as AppLang;

  function switchLang(nextLang: AppLang): void {
    persistLang(nextLang);
    void i18n.switchLang(nextLang);
  }

  return (
    <div className="language-select">
      <span className="language-select-label">{t("language.label")}</span>
      <Select value={lang} onValueChange={(value) => switchLang(value as AppLang)}>
        <SelectTrigger className="language-select-trigger" size="sm" aria-label={t("language.label")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="language-select-content" position="popper" align="start">
          {supportedLangs.map((item) => (
            <SelectItem key={item} value={item}>
              {t(`language.${item}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function headingForPath(pathname: string): string {
  const section = pathname.split("/").filter(Boolean)[0];
  if (section === "providers") {
    return "providers";
  }
  if (section === "marketplace") {
    return "marketplace";
  }
  if (section === "oauth-apps") {
    return "oauthApps";
  }
  if (section === "oauth-clients") {
    return "oauthClients";
  }
  if (section === "actions") {
    return "actions";
  }
  if (section === "runs") {
    return "runs";
  }
  if (section === "access") {
    return "access";
  }
  if (section === "vault") {
    return "vault";
  }
  if (section === "resources") {
    return "resources";
  }
  return "overview";
}
