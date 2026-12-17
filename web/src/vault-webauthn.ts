import { ApiError, apiDelete, apiGet, apiPost } from "./api";

export interface VaultWebAuthnCredentialSummary {
  credentialId: string;
  label: string;
  algorithm: number;
  transports: string[];
  createdAt: string;
  lastUsedAt?: string;
}

export interface VaultWebAuthnStatus {
  configured: boolean;
  unlocked: boolean;
  unlockedUntil?: string;
  unlockedCredentialId?: string;
  unlockTtlSeconds: number;
  credentials: VaultWebAuthnCredentialSummary[];
}

export interface VaultExportKeyRef {
  scope: "personal" | "work";
  folder: string;
  name: string;
}

export interface VaultExportDuplicate {
  name: string;
  locations: string[];
}

export interface VaultExportResponse {
  content: string;
  filename: string;
  count: number;
  duplicates: VaultExportDuplicate[];
}

interface RegistrationOptionsJson {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: Array<{ type: "public-key"; alg: number }>;
  timeout: number;
  attestation: AttestationConveyancePreference;
  authenticatorSelection: AuthenticatorSelectionCriteria;
  excludeCredentials: Array<{ type: "public-key"; id: string; transports?: AuthenticatorTransport[] }>;
}

interface AuthenticationOptionsJson {
  challenge: string;
  rpId: string;
  timeout: number;
  userVerification: UserVerificationRequirement;
  allowCredentials: Array<{ type: "public-key"; id: string; transports?: AuthenticatorTransport[] }>;
}

/** Decode a base64url string into an ArrayBuffer-backed Uint8Array for WebAuthn APIs. */
export function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Encode an ArrayBuffer or Uint8Array into unpadded base64url. */
export function bytesToBase64Url(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

/** Whether this browser/origin exposes WebAuthn platform passkey APIs (requires HTTPS or localhost). */
export function isPlatformWebAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.credentials?.create === "function" &&
    typeof navigator.credentials?.get === "function"
  );
}

/** Suggest a readable default device label for a new biometric credential. */
export function suggestDeviceLabel(): string {
  if (typeof navigator === "undefined") {
    return "Touch ID / Face ID";
  }
  const ua = navigator.userAgent || "";
  if (/iPhone/i.test(ua)) return "iPhone Face ID";
  if (/iPad/i.test(ua)) return "iPad Touch ID / Face ID";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Mac Touch ID";
  if (/Windows/i.test(ua)) return "Windows Hello";
  if (/Android/i.test(ua)) return "Android Biometrics";
  return "Touch ID / Face ID";
}

/** Convert a Vault key name into a safe `.env` variable identifier (matches backend). */
export function toDotEnvKeyName(name: string): string {
  const sanitized = name.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([0-9])/, "_$1");
  return sanitized || "SECRET";
}

/** Detect duplicate `.env` variable names across selected items before export. */
export function findDuplicateExportNames(items: readonly VaultExportKeyRef[]): VaultExportDuplicate[] {
  const byEnvName = new Map<string, string[]>();
  for (const item of items) {
    const envName = toDotEnvKeyName(item.name);
    const location = item.folder ? `${item.scope}/${item.folder}/${item.name}` : `${item.scope}/${item.name}`;
    const existing = byEnvName.get(envName);
    if (existing) {
      existing.push(location);
    } else {
      byEnvName.set(envName, [location]);
    }
  }
  const duplicates: VaultExportDuplicate[] = [];
  for (const [name, locations] of byEnvName) {
    if (locations.length > 1) {
      duplicates.push({ name, locations });
    }
  }
  return duplicates.sort((a, b) => a.name.localeCompare(b.name));
}

/** Fetch the current WebAuthn biometric lock status and registered credentials. */
export function getVaultWebAuthnStatus(): Promise<VaultWebAuthnStatus> {
  return apiGet<VaultWebAuthnStatus>("/api/vault/webauthn/status");
}

/** Register a new Touch ID / Face ID platform authenticator and unlock the Vault session. */
export async function registerVaultPasskey(label: string): Promise<{
  credential: VaultWebAuthnCredentialSummary;
  unlocked: boolean;
  unlockedUntil: string;
}> {
  if (!isPlatformWebAuthnSupported()) {
    throw new Error("WebAuthn biometric passkeys require a secure HTTPS origin and a supported browser.");
  }
  const { options } = await apiPost<{ options: RegistrationOptionsJson }>("/api/vault/webauthn/register/options", {});
  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: base64UrlToBytes(options.challenge),
    rp: options.rp,
    user: {
      id: base64UrlToBytes(options.user.id),
      name: options.user.name,
      displayName: options.user.displayName,
    },
    pubKeyCredParams: options.pubKeyCredParams,
    timeout: options.timeout,
    attestation: options.attestation,
    authenticatorSelection: options.authenticatorSelection,
    excludeCredentials: options.excludeCredentials.map((cred) => ({
      type: cred.type,
      id: base64UrlToBytes(cred.id),
      transports: cred.transports,
    })),
  };

  const created = await navigator.credentials.create({ publicKey });
  if (!created || created.type !== "public-key") {
    throw new Error("Biometric registration did not return a public-key credential.");
  }
  const credential = created as PublicKeyCredential;
  const response = credential.response as AuthenticatorAttestationResponse;
  const transports = typeof response.getTransports === "function" ? response.getTransports() : [];

  return apiPost<{
    credential: VaultWebAuthnCredentialSummary;
    unlocked: boolean;
    unlockedUntil: string;
  }>("/api/vault/webauthn/register/verify", {
    id: credential.id,
    rawId: bytesToBase64Url(credential.rawId),
    label: label.trim() || suggestDeviceLabel(),
    transports,
    response: {
      clientDataJSON: bytesToBase64Url(response.clientDataJSON),
      attestationObject: bytesToBase64Url(response.attestationObject),
      transports,
    },
  });
}

/** Prompt Touch ID / Face ID on this device and issue the 5-minute HttpOnly unlock cookie. */
export async function authenticateVaultPasskey(): Promise<{
  unlocked: boolean;
  unlockedUntil: string;
  credentialId: string;
  label: string;
}> {
  if (!isPlatformWebAuthnSupported()) {
    throw new Error("WebAuthn biometric passkeys require a secure HTTPS origin and a supported browser.");
  }
  const { options } = await apiPost<{ options: AuthenticationOptionsJson }>(
    "/api/vault/webauthn/authenticate/options",
    {},
  );
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: base64UrlToBytes(options.challenge),
    rpId: options.rpId,
    timeout: options.timeout,
    userVerification: options.userVerification,
    allowCredentials: options.allowCredentials.map((cred) => ({
      type: cred.type,
      id: base64UrlToBytes(cred.id),
      transports: cred.transports,
    })),
  };

  const assertion = await navigator.credentials.get({ publicKey });
  if (!assertion || assertion.type !== "public-key") {
    throw new Error("Biometric verification did not return a public-key assertion.");
  }
  const credential = assertion as PublicKeyCredential;
  const response = credential.response as AuthenticatorAssertionResponse;

  return apiPost<{
    unlocked: boolean;
    unlockedUntil: string;
    credentialId: string;
    label: string;
  }>("/api/vault/webauthn/authenticate/verify", {
    id: credential.id,
    rawId: bytesToBase64Url(credential.rawId),
    response: {
      clientDataJSON: bytesToBase64Url(response.clientDataJSON),
      authenticatorData: bytesToBase64Url(response.authenticatorData),
      signature: bytesToBase64Url(response.signature),
    },
  });
}

/** Immediately clear the biometric unlock cookie on the server. */
export function lockVaultBiometric(): Promise<{ unlocked: false }> {
  return apiPost<{ unlocked: false }>("/api/vault/webauthn/lock", {});
}

/** Remove a registered Touch ID / Face ID credential by ID. */
export function deleteVaultPasskey(credentialId: string): Promise<{ deleted: true }> {
  return apiDelete<{ deleted: true }>(`/api/vault/webauthn/credentials/${encodeURIComponent(credentialId)}`);
}

/** Check whether an error is a 428 biometric gate error from the Vault API. */
export function readBiometricGateCode(
  error: unknown,
): "vault_biometric_setup_required" | "vault_biometric_required" | null {
  if (!(error instanceof ApiError) || error.status !== 428) {
    return null;
  }
  if (error.code === "vault_biometric_setup_required" || error.code === "vault_biometric_required") {
    return error.code;
  }
  return null;
}

/** Translate browser WebAuthn DOMException names into plain messages. */
export function formatWebAuthnError(error: unknown, fallback: string): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "AbortError") {
      return "Biometric verification was cancelled or timed out.";
    }
    if (error.name === "InvalidStateError") {
      return "This device passkey is already registered for Vault.";
    }
    if (error.name === "NotSupportedError") {
      return "Platform Touch ID / Face ID is not available on this device or browser.";
    }
  }
  return error instanceof Error && error.message ? error.message : fallback;
}
