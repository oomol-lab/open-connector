import type { VaultService } from "../../vault/vault-service.ts";
import type { VaultScope, VaultUpstreamProviderKind } from "../../vault/vault-types.ts";
import type { Context } from "hono";

import { Hono } from "hono";
import { optionalString } from "../../core/cast.ts";
import { isVaultScope } from "../../vault/vault-types.ts";
import { jsonError, readJsonBody } from "./http-utils.ts";

const vaultRequestMaxBytes = 64 * 1024;

export interface VaultRoutesOptions {
  vault: VaultService;
}

/**
 * Admin management routes for the Cloudflare-hosted encrypted Vault and optional
 * Infisical / Doppler Cloud upstream adapters. Mounted under `/api` (admin auth required).
 */
export function createVaultRoutes({ vault }: VaultRoutesOptions): Hono {
  const app = new Hono();

  app.use("/vault*", async (context, next) => {
    await next();
    applyNoStoreHeaders(context);
  });

  app.get("/vault/status", (context) => context.json(vault.getStatus()));

  app.get("/vault/keys", async (context) => {
    const scopeParam = context.req.query("scope");
    const folderParam = context.req.query("folder");
    let scope: VaultScope | undefined;
    if (scopeParam !== undefined && scopeParam !== "") {
      if (!isVaultScope(scopeParam)) {
        return jsonError(context, 400, "invalid_input", "scope must be 'personal' or 'work'.");
      }
      scope = scopeParam;
    }
    const items = await vault.listAdminKeys(scope, folderParam);
    return context.json({ items });
  });

  app.put("/vault/keys", async (context) => {
    const body = await readJsonBody(context, vaultRequestMaxBytes);
    const scope = typeof body.scope === "string" ? body.scope : "";
    const name = typeof body.name === "string" ? body.name : "";
    const value = typeof body.value === "string" ? body.value : "";
    const folder = typeof body.folder === "string" ? body.folder : undefined;
    const description = typeof body.description === "string" ? body.description : undefined;
    const item = await vault.putSecret({ scope, name, value, folder, description });
    return context.json({ item });
  });

  app.post("/vault/keys/reveal", async (context) => {
    const body = await readJsonBody(context, vaultRequestMaxBytes);
    const scope = typeof body.scope === "string" ? body.scope : "";
    const folder = typeof body.folder === "string" ? body.folder : undefined;
    const name = typeof body.name === "string" ? body.name : "";
    const item = await vault.revealAdminSecret({ scope, folder, name });
    return context.json({ item });
  });

  app.patch("/vault/keys/:scope/:name{.+}", async (context) => {
    const scope = context.req.param("scope");
    const name = context.req.param("name");
    const body = await readJsonBody(context, vaultRequestMaxBytes);
    const queryFolder = context.req.query("folder");
    const fromFolder = typeof body.fromFolder === "string" ? body.fromFolder : queryFolder;
    const folder = typeof body.folder === "string" ? body.folder : "";
    const hasDescription = Object.hasOwn(body, "description");
    const description = typeof body.description === "string" ? body.description : undefined;
    const item = await vault.moveSecret({ scope, fromFolder, name, folder, description, hasDescription });
    return context.json({ item });
  });

  app.delete("/vault/keys/:scope/:name{.+}", async (context) => {
    const scope = context.req.param("scope");
    const name = context.req.param("name");
    const folder = context.req.query("folder");
    const deleted = await vault.deleteSecret(scope, name, folder);
    if (!deleted) {
      return jsonError(context, 404, "vault_secret_not_found", `Secret '${name}' was not found in scope '${scope}'.`);
    }
    return context.json({ scope, folder: folder ?? "", name, deleted: true });
  });

  app.get("/vault/upstreams", async (context) => {
    const items = await vault.listUpstreamConfigs();
    return context.json({ items });
  });

  app.put("/vault/upstreams/:scope", async (context) => {
    const scope = context.req.param("scope");
    if (!isVaultScope(scope)) {
      return jsonError(context, 400, "invalid_input", "scope must be 'personal' or 'work'.");
    }
    const body = await readJsonBody(context, vaultRequestMaxBytes);
    const provider = (typeof body.provider === "string" ? body.provider : "") as VaultUpstreamProviderKind;
    const item = await vault.putUpstreamConfig({
      scope,
      provider,
      serviceToken: typeof body.serviceToken === "string" ? body.serviceToken : undefined,
      workspaceId: optionalString(body.workspaceId),
      environment: optionalString(body.environment),
      secretPath: optionalString(body.secretPath),
      project: optionalString(body.project),
      config: optionalString(body.config),
      baseUrl: optionalString(body.baseUrl),
      label: optionalString(body.label),
    });
    return context.json({ item });
  });

  app.delete("/vault/upstreams/:scope", async (context) => {
    const scope = context.req.param("scope");
    if (!isVaultScope(scope)) {
      return jsonError(context, 400, "invalid_input", "scope must be 'personal' or 'work'.");
    }
    const deleted = await vault.deleteUpstreamConfig(scope);
    if (!deleted) {
      return jsonError(
        context,
        404,
        "vault_upstream_not_found",
        `No upstream vault adapter is configured for scope '${scope}'.`,
      );
    }
    return context.json({ scope, deleted: true });
  });

  app.post("/vault/upstreams/:scope/test", async (context) => {
    const scope = context.req.param("scope");
    const result = await vault.testUpstreamConfig(scope, context.req.raw.signal);
    return context.json(result);
  });

  return app;
}

function applyNoStoreHeaders(context: Context): void {
  context.header("Cache-Control", "no-store");
  context.header("Pragma", "no-cache");
  context.header("Cloudflare-CDN-Cache-Control", "no-store");
}
