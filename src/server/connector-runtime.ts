import type { ActionPolicyConfig } from "../core/action-policy.ts";
import type { ProviderHttpDispatchOptions } from "../core/provider-http-dispatch.ts";
import type { ProviderNetworkPolicy } from "../core/provider-network-policy.ts";
import type { RuntimeLogger } from "../core/types.ts";
import type { McpOAuthClientMetadata } from "../custom-mcp/definition.ts";
import type { CustomProvider } from "../provider.ts";
import type { RuntimeJwtConfig } from "./api/runtime-jwt.ts";
import type { S3TransitClientOptions } from "./files/s3-transit-files.ts";
import type { IStagedTransitFileService } from "./files/transit-file-store.ts";
import type { McpOutputMode } from "./mcp-settings.ts";
import type { OAuthServerSettings } from "./oauth/settings.ts";

import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadCatalog } from "../catalog-store.ts";
import { ActionPolicyService } from "../core/action-policy.ts";
import { ProviderLoader } from "../providers/provider-loader.ts";
import { executorModules } from "../providers/registry.generated.ts";
import { DEFAULT_OAUTH_CLOSE_DELAY_SECONDS, normalizeOAuthResultOrigins } from "./api/oauth-completion-page.ts";
import { createRuntimeJwtVerifier } from "./api/runtime-jwt.ts";
import { createConnectApp } from "./connect-app.ts";
import { getConnectorAssetDirectory } from "./connector-assets.ts";
import { registerCustomProviders } from "./custom-providers.ts";
import { cleanupStagedTransitFiles, createNodeTransitFileUpload } from "./files/node-transit-file-upload.ts";
import { TransitFileService } from "./files/transit-files.ts";
import { parseMcpOutputMode } from "./mcp-settings.ts";
import { releaseAfterResponse } from "./response-lifecycle.ts";
import { createSecretCodec } from "./secrets/secret-codec.ts";
import { createDirectoryMigrationSource } from "./storage/migration-source.ts";
import { createNodeRuntimeDatabase } from "./storage/node-runtime-database.ts";
import { DEFAULT_RUN_LIMIT } from "./storage/runtime-store.ts";

/** Where the runtime reads its catalog and migrations from. The package default is its bundled assets directory. */
export interface ConnectorAssets {
  /** Directory of generated provider catalog JSON files. */
  catalogDir: string;
  /** Schema-free startup index of `catalogDir`, or undefined when the generator did not write one. */
  catalogIndexFile?: string;
  /** Directory of SQL migrations: `*.sql` for SQLite and `postgresql/*.sql` for PostgreSQL. */
  migrationDirectory: string;
}

/** Use PostgreSQL instead of the SQLite database under `dataDir`. */
export interface ConnectorPostgresOptions {
  connectionString: string;
  /** Connection pool size. */
  poolMax?: number;
  /** Time allowed to establish one connection. */
  connectionTimeoutMs?: number;
}

export interface ConnectorS3Options extends S3TransitClientOptions {
  bucket: string;
}

/** Retention and size limit of the files exchanged with providers. */
export interface ConnectorTransitFileOptions {
  /** Lifetime of a transit file before cleanup. Defaults to one day. */
  ttlSeconds?: number;
  /** Maximum upload size. Defaults to 100 MiB. */
  maxBytes?: number;
  /** Omit to store transit files under dataDir/files. */
  s3?: ConnectorS3Options;
}

/** Explicit configuration for one Node.js or Bun runtime. Environment variables are owned by the host. */
export interface ConnectorRuntimeOptions {
  /** Writable directory for the SQLite database, local transit files and upload staging. */
  dataDir: string;
  /** External HTTP(S) URL, optionally including a mount path such as /connector. */
  publicOrigin: string;
  /** False when the host supplied a development fallback instead of an explicit public origin. */
  publicOriginConfigured?: boolean;
  /** Encrypts stored credentials, OAuth client configuration, pending OAuth state and replayed action responses. Omit to store them in plain text. */
  encryptionKey?: string;
  /** Bearer token required for management requests such as connections, OAuth clients and policies. Omit to leave them open. */
  adminToken?: string;
  /** Static bearer token for the /v1 and /mcp execution API. JWT verification and console-issued tokens are the alternatives. */
  runtimeToken?: string;
  /** Which credentials `/mcp` + `/v1` accept; default `runtime_token` (historical behavior). */
  authMode?: "none" | "runtime_token" | "oauth" | "mixed";
  /** Inbound OAuth 2.1 authorization server for remote MCP clients (ChatGPT et al). */
  oauth?: OAuthServerSettings;
  /**
   * Trust reverse-proxy forwarding headers when keying the OAuth endpoints'
   * rate-limit buckets. Default `false`; see `OAuthRoutesOptions`.
   */
  trustProxyHeaders?: boolean;
  /** Dedicated bearer token for inbound provider event verification. Kept separate from the admin token. */
  eventVerifyToken?: string;
  /** Verify /v1 bearer tokens as JWTs against a JWKS endpoint. */
  jwt?: RuntimeJwtConfig;
  postgres?: ConnectorPostgresOptions;
  network?: ProviderNetworkPolicy;
  /** Opt-in admission and result feedback for every provider HTTP transport attempt. */
  providerHttpDispatch?: ProviderHttpDispatchOptions;
  /** Allow or block actions, proxies and Triggers by name. */
  actionPolicy?: ActionPolicyConfig;
  /** Services, or `*`, whose connections may carry their own OAuth client instead of the configured one. */
  allowedCustomOAuth?: string[];
  transitFiles?: ConnectorTransitFileOptions;
  /** Maximum number of recent action run records to retain. */
  runLimit?: number;
  /** Read action JSON schemas from the catalog files on demand instead of holding them in memory. Defaults to true. */
  lazySchemas?: boolean;
  /** Provider files whose action schemas stay cached while `lazySchemas` is on. */
  schemaCacheFiles?: number;
  /** Custom providers registered at startup next to the bundled ones. An invalid definition or a bundled or repeated service id fails startup. */
  customProviders?: readonly CustomProvider[];
  /** Override the bundled catalog and migrations. */
  assets?: ConnectorAssets;
  /** Receives startup and request diagnostics. Omit for silence. */
  logger?: RuntimeLogger;
  /** The standalone host opts into API-reference HTML. Authorization completion pages are always available. */
  apiReference?: boolean;
  /** Defaults to compatible JSON text. Use compact only with clients that consume structuredContent. */
  mcpOutputMode?: McpOutputMode;
  /** Seconds the OAuth completion page waits before closing its window. Defaults to 5; `0` closes it as soon as it loads. */
  oauthCloseDelaySeconds?: number;
  /** Exact origins a provider-refusal callback page may post its result to. Never `*`. */
  oauthResultOrigins?: string[];
  /** Name and links Connect sends when it registers its own OAuth client with a custom MCP server. */
  customMcpOAuthClient?: McpOAuthClientMetadata;
}

/** Standard web requests are the host boundary; credentials, databases and framework objects stay private. */
export interface ConnectorRuntime {
  readonly runtimeAuthConfigured: boolean;
  /** Cancellation follows SSE bodies until they end. */
  fetch(request: Request): Promise<Response>;
  /** Abort active requests, wait for their handlers, and close owned resources. Safe to call repeatedly. */
  close(): Promise<void>;
}

export { getConnectorAssetDirectory } from "./connector-assets.ts";

/** Create a headless runtime without opening a listener or installing process signal handlers. */
export async function createConnectorRuntime(options: ConnectorRuntimeOptions): Promise<ConnectorRuntime> {
  const publicUrl = new URL(options.publicOrigin);
  if (
    !["http:", "https:"].includes(publicUrl.protocol) ||
    publicUrl.username ||
    publicUrl.password ||
    publicUrl.search ||
    publicUrl.hash
  )
    throw new Error("publicOrigin must be an HTTP(S) URL without credentials, query or fragment.");
  const mountPath = publicUrl.pathname.replace(/\/+$/, "");
  const publicOrigin = `${publicUrl.origin}${mountPath}`;
  if (!options.dataDir.trim()) throw new Error("dataDir must not be empty.");
  const dataDir = resolve(options.dataDir);
  const mcpOutputMode = parseMcpOutputMode(options.mcpOutputMode);
  const ttlSeconds = options.transitFiles?.ttlSeconds ?? 86400;
  const maxBytes = options.transitFiles?.maxBytes ?? 100 * 1024 * 1024;
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0)
    throw new Error("transitFiles.ttlSeconds must be a positive number of seconds.");
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error("transitFiles.maxBytes must be a positive number.");
  const oauthCloseDelaySeconds = options.oauthCloseDelaySeconds ?? DEFAULT_OAUTH_CLOSE_DELAY_SECONDS;
  if (!Number.isInteger(oauthCloseDelaySeconds) || oauthCloseDelaySeconds < 0)
    throw new Error("oauthCloseDelaySeconds must be a non-negative integer of seconds.");
  // The same rules as `OOMOL_CONNECT_OAUTH_RESULT_ORIGINS`: a host passing the option directly must not be able
  // to make the refusal page post OAuth state to `*` or to a value that is not an origin.
  const oauthResultOrigins = normalizeOAuthResultOrigins(options.oauthResultOrigins ?? []);
  const assetDirectory = getConnectorAssetDirectory();
  const assets = options.assets ?? {
    catalogDir: join(assetDirectory, "catalog/apps"),
    catalogIndexFile: join(assetDirectory, "catalog/apps-index.json"),
    migrationDirectory: join(assetDirectory, "migrations"),
  };
  // Copy the list so a later change to the host's array cannot split the registry from the catalog.
  const customProviders = [...(options.customProviders ?? [])];
  const modules = registerCustomProviders({
    bundledModules: executorModules,
    bundledServices: Object.keys(executorModules),
    customProviders,
  });
  const secretCodec = createSecretCodec(options.encryptionKey);
  const verifyRuntimeJwt = await createRuntimeJwtVerifier(options.jwt ?? {});
  const lazySchemas = options.lazySchemas ?? true;
  if (lazySchemas && !assets.catalogIndexFile) {
    options.logger?.warn(
      { catalogDir: assets.catalogDir },
      "catalog index is missing; reading every provider file at startup. Run npm run generate:catalog to write catalog/apps-index.json",
    );
  }
  const catalog = await loadCatalog(assets.catalogDir, {
    executableServices: Object.keys(modules),
    customProviders: customProviders.map((provider) => provider.definition),
    lazySchemas,
    lazySchemaCacheFiles: options.schemaCacheFiles,
    lazySchemaIndexFile: assets.catalogIndexFile,
  });
  options.logger?.info(
    {
      providers: catalog.providers.length,
      actions: catalog.actions.length,
      catalogIndex: lazySchemas && assets.catalogIndexFile !== undefined,
    },
    "catalog loaded",
  );
  await mkdir(dataDir, { recursive: true });
  const common = {
    migrations: createDirectoryMigrationSource(assets.migrationDirectory),
    secretCodec,
    logger: options.logger,
    runLimit: options.runLimit ?? DEFAULT_RUN_LIMIT,
  };
  const database = await createNodeRuntimeDatabase(
    options.postgres
      ? { ...common, backend: "postgresql", ...options.postgres }
      : { ...common, backend: "sqlite", path: join(dataDir, "connect.sqlite") },
  );
  let closeFiles = (): void => {};
  try {
    let transitFiles: IStagedTransitFileService;
    if (options.transitFiles?.s3) {
      const { createS3TransitClient, S3TransitFileService } = await import("./files/s3-transit-files.ts");
      const client = createS3TransitClient(options.transitFiles.s3);
      closeFiles = () => client.destroy();
      transitFiles = new S3TransitFileService({
        client,
        bucket: options.transitFiles.s3.bucket,
        publicOrigin,
        ttlSeconds,
        maxBytes,
      });
    } else {
      transitFiles = new TransitFileService({ rootDir: join(dataDir, "files"), publicOrigin, ttlSeconds, maxBytes });
    }
    const tempDir = join(dataDir, "tmp/transit-files");
    await transitFiles.cleanupExpired();
    await cleanupStagedTransitFiles(tempDir, ttlSeconds * 1000);
    const { app, runtimeAuthConfigured, saasCleanup, triggerMaintenance } = await createConnectApp({
      catalog,
      customProviderServices: customProviders.map((provider) => provider.definition.service),
      network: options.network,
      providerLoader: new ProviderLoader(modules),
      providerHttpDispatch: options.providerHttpDispatch,
      runtimeDatabase: database,
      transitFiles,
      uploadTransitFile: createNodeTransitFileUpload({ transitFiles, tempDir }),
      publicOrigin,
      configuredOrigin: options.publicOriginConfigured === false ? undefined : publicOrigin,
      secretCodec,
      adminToken: options.adminToken,
      runtimeToken: options.runtimeToken,
      authMode: options.authMode,
      oauth: options.oauth,
      trustProxyHeaders: options.trustProxyHeaders,
      eventVerifyToken: options.eventVerifyToken,
      mcpOutputMode,
      verifyRuntimeJwt,
      actionPolicy: new ActionPolicyService(options.actionPolicy),
      allowedCustomOAuth: options.allowedCustomOAuth,
      logger: options.logger,
      serveDocumentation: options.apiReference ?? false,
      oauthCloseDelaySeconds,
      oauthResultOrigins,
      customMcpOAuthClient: options.customMcpOAuthClient,
    });
    const grantCleanup = setInterval(() => {
      void database.connectionStore.grants
        ?.cleanup()
        .catch(() => options.logger?.warn({ errorCode: "grant_cleanup_failed" }, "OAuth grant cleanup failed"));
    }, 60_000);
    grantCleanup.unref();
    saasCleanup.start();
    triggerMaintenance.start();
    // Independent controllers prevent SDK abort listeners from pinning completed requests to a runtime-wide signal.
    const pending = new Set<Promise<Response>>();
    interface ActiveRequest {
      release: () => void;
      /** Keep the intermediate Request reachable so Node continues forwarding aborts. */
      derived: Request;
    }
    const active = new Map<AbortController, ActiveRequest>();
    let closing: Promise<void> | undefined;
    return {
      runtimeAuthConfigured,
      fetch(request) {
        if (closing) return Promise.resolve(Response.json({ error: "runtime_closed" }, { status: 503 }));
        const url = new URL(request.url);
        if (mountPath && url.pathname !== mountPath && !url.pathname.startsWith(`${mountPath}/`))
          return Promise.resolve(new Response("Not found", { status: 404 }));
        url.pathname = url.pathname.slice(mountPath.length) || "/";
        const controller = new AbortController();
        const caller = request.signal;
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          active.delete(controller);
          caller.removeEventListener("abort", follow);
        };
        const follow = () => {
          controller.abort(caller.reason);
          release();
        };
        // Build the forwarded request first: the constructor throws synchronously for a request whose body was already
        // consumed, and nothing is registered yet that would need cleaning up.
        // Node forwards an abort through an intermediate Request only while that Request is reachable, so the
        // registration holds it until the request is released.
        const derived = new Request(request, { signal: controller.signal });
        const forwarded = new Request(url, derived);
        active.set(controller, { release, derived });
        if (caller.aborted) follow();
        else caller.addEventListener("abort", follow, { once: true });
        const response = Promise.resolve()
          .then(() => app.fetch(forwarded))
          .then(
            (produced) => {
              if (released) return produced;
              return releaseAfterResponse(produced, controller, release);
            },
            (error) => {
              release();
              throw error;
            },
          );
        pending.add(response);
        const settle = () => pending.delete(response);
        void response.then(settle, settle);
        return response;
      },
      close() {
        if (!closing) {
          closing = Promise.resolve().then(async () => {
            clearInterval(grantCleanup);
            const reason = new Error("Open Connector runtime is closing.");
            for (const [controller, { release }] of active) {
              controller.abort(reason);
              release();
            }
            await Promise.allSettled([...pending, saasCleanup.close(), triggerMaintenance.close()]);
            try {
              await database.close();
            } finally {
              closeFiles();
            }
          });
        }
        return closing;
      },
    };
  } catch (error) {
    try {
      await database.close();
    } finally {
      closeFiles();
    }
    throw error;
  }
}

export type { RuntimeProviderSetup } from "./api/runtime-api.ts";
