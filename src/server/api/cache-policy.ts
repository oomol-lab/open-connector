export interface ResponseCachePolicy {
  cacheControl: string;
  cloudflareCdnCacheControl?: string;
  vary?: string;
}

const catalogBrowserCacheControl = "public, max-age=0, must-revalidate";
const catalogEdgeCacheControl = "public, max-age=31536000, stale-while-revalidate=86400";

export function getResponseCachePolicy(
  method: string,
  path: string,
  status: number,
  explicitLocale = false,
  dynamicCatalog = false,
): ResponseCachePolicy | undefined {
  if (isCatalogResponse(method, path) && ((status >= 200 && status < 300) || status === 304)) {
    if (dynamicCatalog) {
      if (path === "/api/providers") {
        // `/api/providers` emits a content-hashed ETag that changes immediately whenever custom MCP
        // providers change. `private, no-cache` keeps CDNs/proxies from caching while allowing the
        // browser to revalidate privately with `If-None-Match` and receive a 0-byte `304`.
        return {
          cacheControl: "private, no-cache",
          cloudflareCdnCacheControl: "no-store",
          vary: "Authorization, Cookie, Accept-Encoding, Accept-Language",
        };
      }
      return { cacheControl: "private, no-store", cloudflareCdnCacheControl: "no-store" };
    }
    return {
      cacheControl: catalogBrowserCacheControl,
      cloudflareCdnCacheControl: isProviderCatalog(path) && !explicitLocale ? "no-store" : catalogEdgeCacheControl,
      vary: isProviderCatalog(path)
        ? "Authorization, Cookie, Accept-Encoding, Accept-Language"
        : "Authorization, Cookie, Accept-Encoding",
    };
  }

  if (
    path.startsWith("/v1/connection-requests/") ||
    path === "/api/oauth/connection-requests" ||
    path.startsWith("/api/oauth/connection-requests/") ||
    path === "/oauth/saas/complete"
  )
    return { cacheControl: "private, no-store" };

  if (isRuntimeResponsePath(path)) {
    return { cacheControl: "no-store" };
  }

  return undefined;
}

function isCatalogResponse(method: string, path: string): boolean {
  if (method !== "GET" && method !== "HEAD") {
    return false;
  }

  // Runtime catalogs depend on mutable configuration and access policy.
  // Only static catalogs can use the shared edge cache.
  return (
    path === "/api/providers" ||
    /^\/api\/providers\/[^/]+$/.test(path) ||
    path === "/api/actions" ||
    (path !== "/api/actions/search" && /^\/api\/actions\/[^/]+$/.test(path))
  );
}

function isRuntimeResponsePath(path: string): boolean {
  return (
    path === "/health" ||
    path === "/openapi.json" ||
    path === "/docs" ||
    path.startsWith("/docs/") ||
    path === "/api" ||
    path.startsWith("/api/") ||
    path === "/v1" ||
    path.startsWith("/v1/") ||
    path === "/mcp" ||
    path.startsWith("/mcp/") ||
    path === "/oauth" ||
    path.startsWith("/oauth/")
  );
}

function isProviderCatalog(path: string): boolean {
  return path === "/api/providers" || /^\/api\/providers\/[^/]+$/.test(path);
}
