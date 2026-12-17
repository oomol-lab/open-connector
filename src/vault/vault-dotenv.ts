import type { VaultScope } from "./vault-types.ts";

/** One key reference selected for `.env` export. */
export interface VaultExportKeyRef {
  scope: VaultScope;
  folder: string;
  name: string;
}

/** One decrypted entry formatted into a `.env` file. */
export interface VaultDotEnvEntry {
  scope: VaultScope;
  folder: string;
  name: string;
  value: string;
}

/** Duplicate key name collision detected across different folders/scopes in an export selection. */
export interface VaultExportDuplicate {
  name: string;
  locations: string[];
}

const bareEnvValuePattern = /^[A-Za-z0-9_./:@+-]+$/;

/**
 * Format a single value safely for `.env` files.
 * Quotes any value containing whitespace, `#`, `$`, quotes, backslashes, `=`, control chars, or newlines.
 */
export function formatDotEnvValue(value: string): string {
  if (value.length === 0) {
    return '""';
  }
  if (bareEnvValuePattern.test(value)) {
    return value;
  }
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", "\\$")
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t");
  return `"${escaped}"`;
}

/**
 * Convert a Vault key name into a safe `.env` variable identifier.
 * Preserves valid POSIX env names and replaces separators like `/`, `.`, `:`, `-` with `_`.
 */
export function toDotEnvKeyName(name: string): string {
  const sanitized = name.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([0-9])/, "_$1");
  return sanitized || "SECRET";
}

/** Detect duplicate `.env` variable names across selected items so export never silently clobbers a key. */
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

/** Format decrypted vault entries into a clean, shell-safe `.env` document. */
export function formatDotEnv(entries: readonly VaultDotEnvEntry[]): string {
  const lines: string[] = [];
  for (const entry of entries) {
    const key = toDotEnvKeyName(entry.name);
    lines.push(`${key}=${formatDotEnvValue(entry.value)}`);
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/** Suggest a clean `.env` filename derived from the common folder or scope of the exported keys. */
export function suggestDotEnvFilename(items: readonly VaultExportKeyRef[]): string {
  if (items.length === 0) {
    return "vault.env";
  }
  const uniqueFolders = new Set(items.map((item) => item.folder).filter(Boolean));
  if (uniqueFolders.size === 1) {
    const [folder] = uniqueFolders;
    const slug = folder
      .replaceAll("/", "-")
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .replace(/-{2,}/g, "-")
      .replace(/^-+|-+$/g, "");
    if (slug) {
      return `${slug}.env`;
    }
  }
  const uniqueScopes = new Set(items.map((item) => item.scope));
  if (uniqueScopes.size === 1) {
    const [scope] = uniqueScopes;
    return `${scope}.env`;
  }
  return "vault.env";
}
