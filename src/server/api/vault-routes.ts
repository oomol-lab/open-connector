import type { VaultService } from "../../vault/vault-service.ts";
import type { VaultScope, VaultUpstreamProviderKind } from "../../vault/vault-types.ts";
import type { Context } from "hono";

import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { optionalString } from "../../core/cast.ts";
import { isVaultScope } from "../../vault/vault-types.ts";
import {
  createVaultUnlockToken,
  VAULT_UNLOCK_COOKIE_NAME,
  VAULT_UNLOCK_TTL_SECONDS,
  verifyVaultUnlockToken,
} from "../../vault/vault-webauthn.ts";
import { jsonError, readJsonBody } from "./http-utils.ts";

const vaultRequestMaxBytes = 128 * 1024;
let cachedEphemeralFallbackUnlockSecret: string | undefined;

function getEphemeralFallbackUnlockSecret(): string {
  if (!cachedEphemeralFallbackUnlockSecret) {
    cachedEphemeralFallbackUnlockSecret = crypto.randomUUID();
  }
  return cachedEphemeralFallbackUnlockSecret;
}

export interface VaultRoutesOptions {
  vault: VaultService;
  publicOrigin?: string;
  unlockSigningSecret?: string;
}

/** Clear the short-lived biometric vault unlock cookie (e.g. on lock or admin logout). */
export function clearVaultUnlockCookie(context: Context): void {
  deleteCookie(context, VAULT_UNLOCK_COOKIE_NAME, {
    httpOnly: true,
    sameSite: "Strict",
    secure: context.req.url.startsWith("https://"),
    path: "/api/vault",
  });
}

/**
 * Admin management routes for the Cloudflare-hosted encrypted Vault, optional
 * Infisical / Doppler Cloud upstream adapters, `.env` export, and Touch ID / Face ID WebAuthn lock.
 * Mounted under `/api` (admin auth required).
 */
export function createVaultRoutes({ vault, publicOrigin, unlockSigningSecret }: VaultRoutesOptions): Hono {
  const app = new Hono();
  const configuredSigningSecret = unlockSigningSecret?.trim() || "";
  const resolveSigningSecret = (): string => configuredSigningSecret || getEphemeralFallbackUnlockSecret();

  const resolveOrigin = (context: Context): string => {
    if (publicOrigin) {
      try {
        return new URL(publicOrigin).origin;
      } catch {
        // Fall back to request URL origin.
      }
    }
    return new URL(context.req.url).origin;
  };

  const readUnlockState = async (
    context: Context,
    knownCredentials?: readonly { credentialId: string }[],
  ): Promise<{ unlocked: boolean; unlockedUntil?: string; credentialId?: string }> => {
    const cookieValue = getCookie(context, VAULT_UNLOCK_COOKIE_NAME);
    const verified = await verifyVaultUnlockToken(cookieValue, resolveSigningSecret());
    if (!verified.valid) {
      return { unlocked: false };
    }
    // Ensure the credential that created the unlock session is still registered.
    const credentials = knownCredentials ?? (await vault.listWebAuthnCredentials());
    if (!credentials.some((cred) => cred.credentialId === verified.credentialId)) {
      clearVaultUnlockCookie(context);
      return { unlocked: false };
    }
    return {
      unlocked: true,
      unlockedUntil: verified.expiresAt,
      credentialId: verified.credentialId,
    };
  };

  const issueUnlockCookie = async (context: Context, credentialId: string): Promise<{ unlockedUntil: string }> => {
    const issued = await createVaultUnlockToken({
      signingSecret: resolveSigningSecret(),
      credentialId,
    });
    setCookie(context, VAULT_UNLOCK_COOKIE_NAME, issued.token, {
      httpOnly: true,
      maxAge: VAULT_UNLOCK_TTL_SECONDS,
      sameSite: "Strict",
      secure: context.req.url.startsWith("https://") || resolveOrigin(context).startsWith("https://"),
      path: "/api/vault",
    });
    return { unlockedUntil: issued.expiresAt };
  };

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
    // When biometric lock passkeys are registered, require the 5-minute Touch ID / Face ID unlock window.
    if (await vault.hasWebAuthnCredentials()) {
      const unlockState = await readUnlockState(context);
      if (!unlockState.unlocked) {
        return jsonError(
          context,
          428,
          "vault_biometric_required",
          "Verify with Touch ID / Face ID to copy or reveal vault keys.",
        );
      }
    }
    const body = await readJsonBody(context, vaultRequestMaxBytes);
    const scope = typeof body.scope === "string" ? body.scope : "";
    const folder = typeof body.folder === "string" ? body.folder : undefined;
    const name = typeof body.name === "string" ? body.name : "";
    const item = await vault.revealAdminSecret({ scope, folder, name });
    return context.json({ item });
  });

  app.post("/vault/keys/export", async (context) => {
    const hasPasskey = await vault.hasWebAuthnCredentials();
    if (!hasPasskey) {
      return jsonError(
        context,
        428,
        "vault_biometric_setup_required",
        "Set up Touch ID / Face ID lock before exporting a .env file.",
      );
    }
    const unlockState = await readUnlockState(context);
    if (!unlockState.unlocked) {
      return jsonError(
        context,
        428,
        "vault_biometric_required",
        "Verify with Touch ID / Face ID to export selected keys as .env.",
      );
    }

    const body = await readJsonBody(context, vaultRequestMaxBytes);
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const items = rawItems.map((entry) => {
      const record =
        entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {};
      return {
        scope: typeof record.scope === "string" ? record.scope : "",
        folder: typeof record.folder === "string" ? record.folder : undefined,
        name: typeof record.name === "string" ? record.name : "",
      };
    });
    const allowDuplicates = body.allowDuplicates === true;
    const exported = await vault.exportAdminDotEnv({ items, allowDuplicates });
    return context.json(exported);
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

  app.get("/vault/webauthn/status", async (context) => {
    const credentials = await vault.listWebAuthnCredentials();
    const unlockState = await readUnlockState(context, credentials);
    return context.json({
      configured: credentials.length > 0,
      unlocked: unlockState.unlocked,
      unlockedUntil: unlockState.unlockedUntil,
      unlockedCredentialId: unlockState.credentialId,
      unlockTtlSeconds: VAULT_UNLOCK_TTL_SECONDS,
      credentials,
    });
  });

  app.post("/vault/webauthn/register/options", async (context) => {
    const options = await vault.beginWebAuthnRegistration(resolveOrigin(context));
    return context.json({ options });
  });

  app.post("/vault/webauthn/register/verify", async (context) => {
    const body = await readJsonBody(context, vaultRequestMaxBytes);
    const responseObj =
      body.response && typeof body.response === "object" && !Array.isArray(body.response)
        ? (body.response as Record<string, unknown>)
        : body;
    const credential = await vault.completeWebAuthnRegistration({
      origin: resolveOrigin(context),
      rawId: typeof body.rawId === "string" ? body.rawId : typeof body.id === "string" ? body.id : "",
      clientDataJSON: typeof responseObj.clientDataJSON === "string" ? responseObj.clientDataJSON : "",
      attestationObject: typeof responseObj.attestationObject === "string" ? responseObj.attestationObject : "",
      transports: Array.isArray(responseObj.transports)
        ? responseObj.transports.filter((item): item is string => typeof item === "string")
        : Array.isArray(body.transports)
          ? body.transports.filter((item): item is string => typeof item === "string")
          : undefined,
      label: optionalString(body.label),
    });
    const { unlockedUntil } = await issueUnlockCookie(context, credential.credentialId);
    return context.json({
      credential,
      unlocked: true,
      unlockedUntil,
    });
  });

  app.post("/vault/webauthn/authenticate/options", async (context) => {
    const options = await vault.beginWebAuthnAuthentication(resolveOrigin(context));
    return context.json({ options });
  });

  app.post("/vault/webauthn/authenticate/verify", async (context) => {
    const body = await readJsonBody(context, vaultRequestMaxBytes);
    const responseObj =
      body.response && typeof body.response === "object" && !Array.isArray(body.response)
        ? (body.response as Record<string, unknown>)
        : body;
    const credentialId = typeof body.rawId === "string" ? body.rawId : typeof body.id === "string" ? body.id : "";
    const verified = await vault.completeWebAuthnAuthentication({
      origin: resolveOrigin(context),
      credentialId,
      clientDataJSON: typeof responseObj.clientDataJSON === "string" ? responseObj.clientDataJSON : "",
      authenticatorData: typeof responseObj.authenticatorData === "string" ? responseObj.authenticatorData : "",
      signature: typeof responseObj.signature === "string" ? responseObj.signature : "",
    });
    const { unlockedUntil } = await issueUnlockCookie(context, verified.credentialId);
    return context.json({
      unlocked: true,
      unlockedUntil,
      credentialId: verified.credentialId,
      label: verified.label,
    });
  });

  app.post("/vault/webauthn/lock", (context) => {
    clearVaultUnlockCookie(context);
    return context.json({ unlocked: false });
  });

  app.delete("/vault/webauthn/credentials/:id", async (context) => {
    const credentialId = context.req.param("id");
    const deleted = await vault.deleteWebAuthnCredential(credentialId);
    if (!deleted) {
      return jsonError(context, 404, "vault_webauthn_not_found", "Biometric credential was not found.");
    }
    clearVaultUnlockCookie(context);
    return context.json({ credentialId, deleted: true, unlocked: false });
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
