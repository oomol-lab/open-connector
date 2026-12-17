import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

export type OcVaultScope = "personal" | "work";

export const DEFAULT_OC_VAULT_ORIGIN = "https://open-connector.nicholasyan.site";
export const DEFAULT_OC_VAULT_CONFIG_REL = join(".config", "open-connector", "vault.json");

const envVarNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const localHttpHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Metadata returned by `vault.list_keys` (never contains secret plaintext). */
export interface VaultKeyListItem {
  name: string;
  scope: OcVaultScope;
  folder: string;
  provider: string;
  updated_at: string;
  hint: string;
  description?: string;
}

/** One `--env VAR[=key_name]` binding requested for `oc-vault run`. */
export interface VaultEnvBinding {
  envVar: string;
  keyName: string;
  folder?: string;
}

/** Parsed CLI command for `oc-vault`. */
export type ParsedOcVaultCommand =
  | { kind: "help" }
  | {
      kind: "list";
      scope?: OcVaultScope;
      folder?: string;
      json: boolean;
      origin?: string;
    }
  | {
      kind: "run";
      scope: OcVaultScope;
      folder?: string;
      bindings: VaultEnvBinding[];
      command: string[];
      origin?: string;
    };

/** One secret entry registered with `SecretRedactor`. */
export interface RedactorSecretEntry {
  keyName: string;
  value: string;
}

/** Resolved authentication & origin configuration for talking to Open Connector. */
export interface OcVaultClientConfig {
  origin: string;
  token: string;
  tokenSource: string;
}

/** Options for resolving local `oc-vault` auth configuration. */
export interface ResolveOcVaultConfigOptions {
  scope?: OcVaultScope;
  originOverride?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  configPath?: string;
  platform?: NodeJS.Platform;
}

/** Injectable fetch function type for testing. */
export type OcVaultFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Error thrown for CLI usage, config, permission, or remote API failures (never contains secret values). */
export class OcVaultError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = "OcVaultError";
    this.exitCode = exitCode;
  }
}

/** Validate that a string is a supported vault scope (`personal` or `work`). */
export function isOcVaultScope(value: unknown): value is OcVaultScope {
  return value === "personal" || value === "work";
}

/** Normalize a folder filter such as `"/finance/pft/"` -> `"finance/pft"`. */
export function normalizeFolderPath(folder: string | undefined): string {
  if (!folder) {
    return "";
  }
  return folder
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

/** Parse CLI argv (excluding node & script path) into a structured `oc-vault` command. */
export function parseOcVaultArgs(argv: readonly string[]): ParsedOcVaultCommand {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    return { kind: "help" };
  }

  const subcommand = argv[0];
  if (subcommand === "list") {
    return parseListArgs(argv.slice(1));
  }
  if (subcommand === "run") {
    return parseRunArgs(argv.slice(1));
  }

  throw new OcVaultError(
    `Unknown command '${subcommand}'. Expected 'list' or 'run'. Run 'oc-vault --help' for usage.`,
    2,
  );
}

function parseListArgs(args: readonly string[]): ParsedOcVaultCommand {
  let scope: OcVaultScope | undefined;
  let folder: string | undefined;
  let origin: string | undefined;
  let json = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") {
      return { kind: "help" };
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--scope") {
      const value = args[++i];
      if (!isOcVaultScope(value)) {
        throw new OcVaultError("--scope must be 'personal' or 'work'.", 2);
      }
      scope = value;
      continue;
    }
    if (arg.startsWith("--scope=")) {
      const value = arg.slice("--scope=".length);
      if (!isOcVaultScope(value)) {
        throw new OcVaultError("--scope must be 'personal' or 'work'.", 2);
      }
      scope = value;
      continue;
    }
    if (arg === "--folder") {
      const value = args[++i];
      if (value === undefined) {
        throw new OcVaultError("--folder requires a folder path value.", 2);
      }
      folder = normalizeFolderPath(value);
      continue;
    }
    if (arg.startsWith("--folder=")) {
      folder = normalizeFolderPath(arg.slice("--folder=".length));
      continue;
    }
    if (arg === "--origin") {
      const value = args[++i];
      if (!value) {
        throw new OcVaultError("--origin requires a URL value.", 2);
      }
      origin = value;
      continue;
    }
    if (arg.startsWith("--origin=")) {
      origin = arg.slice("--origin=".length);
      continue;
    }
    throw new OcVaultError(`Unknown option '${arg}' for 'oc-vault list'.`, 2);
  }

  return { kind: "list", scope, folder, json, origin };
}

function parseRunArgs(args: readonly string[]): ParsedOcVaultCommand {
  let scope: OcVaultScope | undefined;
  let folder: string | undefined;
  let origin: string | undefined;
  const bindings: VaultEnvBinding[] = [];
  let command: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      command = args.slice(i + 1);
      break;
    }
    if (arg === "-h" || arg === "--help") {
      return { kind: "help" };
    }
    if (arg === "--scope") {
      const value = args[++i];
      if (!isOcVaultScope(value)) {
        throw new OcVaultError("--scope must be 'personal' or 'work'.", 2);
      }
      scope = value;
      continue;
    }
    if (arg.startsWith("--scope=")) {
      const value = arg.slice("--scope=".length);
      if (!isOcVaultScope(value)) {
        throw new OcVaultError("--scope must be 'personal' or 'work'.", 2);
      }
      scope = value;
      continue;
    }
    if (arg === "--folder") {
      const value = args[++i];
      if (value === undefined) {
        throw new OcVaultError("--folder requires a folder path value.", 2);
      }
      folder = normalizeFolderPath(value);
      continue;
    }
    if (arg.startsWith("--folder=")) {
      folder = normalizeFolderPath(arg.slice("--folder=".length));
      continue;
    }
    if (arg === "--env" || arg === "-e") {
      const value = args[++i];
      if (!value) {
        throw new OcVaultError("--env requires a VAR or VAR=key_name mapping.", 2);
      }
      bindings.push(parseEnvBinding(value));
      continue;
    }
    if (arg.startsWith("--env=")) {
      bindings.push(parseEnvBinding(arg.slice("--env=".length)));
      continue;
    }
    if (arg === "--origin") {
      const value = args[++i];
      if (!value) {
        throw new OcVaultError("--origin requires a URL value.", 2);
      }
      origin = value;
      continue;
    }
    if (arg.startsWith("--origin=")) {
      origin = arg.slice("--origin=".length);
      continue;
    }
    throw new OcVaultError(`Unknown option '${arg}' for 'oc-vault run'. Put '--' before the command to execute.`, 2);
  }

  if (!scope) {
    throw new OcVaultError("'oc-vault run' requires --scope personal|work.", 2);
  }
  if (bindings.length === 0) {
    throw new OcVaultError("'oc-vault run' requires at least one --env VAR[=key_name] binding.", 2);
  }
  if (command.length === 0) {
    throw new OcVaultError("'oc-vault run' requires a command after '--'.", 2);
  }

  const resolvedBindings = bindings.map((binding) =>
    folder !== undefined && binding.folder === undefined ? { ...binding, folder } : binding,
  );
  return { kind: "run", scope, folder, bindings: resolvedBindings, command, origin };
}

function parseEnvBinding(raw: string): VaultEnvBinding {
  const eqIndex = raw.indexOf("=");
  if (eqIndex === -1) {
    const envVar = raw.trim();
    if (!envVarNamePattern.test(envVar)) {
      throw new OcVaultError(`Invalid environment variable name '${envVar}'.`, 2);
    }
    return { envVar, keyName: envVar };
  }
  if (eqIndex === 0 || eqIndex === raw.length - 1) {
    throw new OcVaultError(`Invalid --env mapping '${raw}'. Expected VAR or VAR=key_name.`, 2);
  }
  const envVar = raw.slice(0, eqIndex).trim();
  const keyName = raw.slice(eqIndex + 1).trim();
  if (!envVarNamePattern.test(envVar)) {
    throw new OcVaultError(`Invalid environment variable name '${envVar}'.`, 2);
  }
  if (!keyName) {
    throw new OcVaultError(`Missing vault key name in --env '${raw}'.`, 2);
  }
  return { envVar, keyName };
}

/**
 * Validate and normalize the Open Connector origin URL.
 * Requires HTTPS for every remote host; plain HTTP is permitted only for loopback hosts (`localhost`, `127.0.0.1`, `::1`).
 */
export function normalizeVaultOrigin(rawOrigin: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    throw new OcVaultError(`Invalid origin URL '${rawOrigin}'.`, 2);
  }
  const isHttps = parsed.protocol === "https:";
  const isLoopbackHttp = parsed.protocol === "http:" && localHttpHosts.has(parsed.hostname.toLowerCase());
  if (!isHttps && !isLoopbackHttp) {
    throw new OcVaultError(
      `Refusing to send vault secrets over insecure origin '${parsed.origin}'. Use https:// (or http://localhost for local testing).`,
      2,
    );
  }
  return parsed.origin;
}

/**
 * Resolve Open Connector origin and bearer token from environment variables,
 * owner-only `~/.config/open-connector/vault.json` (`chmod 600`), or `~/.claude.json` fallback.
 */
export function resolveOcVaultConfig(options: ResolveOcVaultConfigOptions = {}): OcVaultClientConfig {
  const env = options.env ?? process.env;
  const home = options.homeDir ?? homedir();
  const platform = options.platform ?? process.platform;
  const configPath = options.configPath ?? env.OC_VAULT_CONFIG ?? join(home, DEFAULT_OC_VAULT_CONFIG_REL);

  let fileOrigin: string | undefined;
  let fileToken: string | undefined;
  let fileTokenSource: string | undefined;

  if (existsSync(configPath)) {
    assertOwnerOnlyFile(configPath, platform);
    const parsed = readJsonConfigFile(configPath);
    if (typeof parsed.origin === "string" && parsed.origin.trim()) {
      fileOrigin = parsed.origin.trim();
    }
    const scopedTokens =
      parsed.tokens && typeof parsed.tokens === "object" && !Array.isArray(parsed.tokens)
        ? (parsed.tokens as Record<string, unknown>)
        : undefined;
    if (options.scope && scopedTokens && typeof scopedTokens[options.scope] === "string") {
      const candidate = (scopedTokens[options.scope] as string).trim();
      if (candidate) {
        fileToken = candidate;
        fileTokenSource = `${configPath} (tokens.${options.scope})`;
      }
    }
    if (!fileToken && typeof parsed.token === "string" && parsed.token.trim()) {
      fileToken = parsed.token.trim();
      fileTokenSource = `${configPath} (token)`;
    }
  }

  const scopeEnvKey =
    options.scope === "personal"
      ? "OC_VAULT_PERSONAL_TOKEN"
      : options.scope === "work"
        ? "OC_VAULT_WORK_TOKEN"
        : undefined;

  const envCandidates: Array<[string, string | undefined]> = [
    ...(scopeEnvKey ? ([[scopeEnvKey, env[scopeEnvKey]]] as Array<[string, string | undefined]>) : []),
    ["OC_VAULT_TOKEN", env.OC_VAULT_TOKEN],
    ["OOMOL_CONNECT_RUNTIME_TOKEN", env.OOMOL_CONNECT_RUNTIME_TOKEN],
    ["OOMOL_CONNECT_ADMIN_TOKEN", env.OOMOL_CONNECT_ADMIN_TOKEN],
  ];

  let token: string | undefined;
  let tokenSource = "";
  for (const [label, value] of envCandidates) {
    if (value && value.trim()) {
      token = value.trim();
      tokenSource = `env:${label}`;
      break;
    }
  }

  if (!token && fileToken && fileTokenSource) {
    token = fileToken;
    tokenSource = fileTokenSource;
  }

  let claudeOrigin: string | undefined;
  if (!token) {
    const claudeFallback = readClaudeMcpOpenConnector(home);
    if (claudeFallback) {
      token = claudeFallback.token;
      tokenSource = claudeFallback.source;
      claudeOrigin = claudeFallback.origin;
    }
  }

  if (!token) {
    throw new OcVaultError(
      `No Open Connector vault token configured. Create ${configPath} (chmod 600) with {"origin":"${DEFAULT_OC_VAULT_ORIGIN}","tokens":{"personal":"oct_..."}} or set OC_VAULT_TOKEN.`,
    );
  }

  const rawOrigin =
    options.originOverride ??
    env.OC_VAULT_ORIGIN ??
    env.OOMOL_CONNECT_ORIGIN ??
    fileOrigin ??
    claudeOrigin ??
    DEFAULT_OC_VAULT_ORIGIN;

  return {
    origin: normalizeVaultOrigin(rawOrigin),
    token,
    tokenSource,
  };
}

function assertOwnerOnlyFile(filePath: string, platform: NodeJS.Platform): void {
  if (platform === "win32") {
    return;
  }
  const mode = statSync(filePath).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new OcVaultError(
      `Refusing to read ${filePath}: permissions are 0${mode.toString(8)}, must be owner-only (0600). Run: chmod 600 "${filePath}"`,
    );
  }
}

function readJsonConfigFile(filePath: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    throw new OcVaultError(
      `Failed to read config file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new OcVaultError(`Invalid JSON in config file ${filePath}.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OcVaultError(`Config file ${filePath} must contain a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function readClaudeMcpOpenConnector(home: string): { token: string; origin?: string; source: string } | undefined {
  const claudePath = join(home, ".claude.json");
  if (!existsSync(claudePath)) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(readFileSync(claudePath, "utf8")) as Record<string, unknown>;
    const servers =
      parsed.mcpServers && typeof parsed.mcpServers === "object" && !Array.isArray(parsed.mcpServers)
        ? (parsed.mcpServers as Record<string, unknown>)
        : undefined;
    const entry =
      servers?.["open-connector"] &&
      typeof servers["open-connector"] === "object" &&
      !Array.isArray(servers["open-connector"])
        ? (servers["open-connector"] as Record<string, unknown>)
        : undefined;
    if (!entry) {
      return undefined;
    }
    const headers =
      entry.headers && typeof entry.headers === "object" && !Array.isArray(entry.headers)
        ? (entry.headers as Record<string, unknown>)
        : undefined;
    const authHeader = typeof headers?.Authorization === "string" ? headers.Authorization.trim() : "";
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (!match?.[1]) {
      return undefined;
    }
    let origin: string | undefined;
    if (typeof entry.url === "string" && entry.url.trim()) {
      try {
        origin = new URL(entry.url.trim()).origin;
      } catch {
        origin = undefined;
      }
    }
    return {
      token: match[1].trim(),
      origin,
      source: `${claudePath} (mcpServers.open-connector)`,
    };
  } catch {
    return undefined;
  }
}

/**
 * Streaming secret redactor that replaces exact, URL-encoded (upper/lower hex, RFC 3986, `+` space),
 * base64, base64-unpadded, base64url, and JSON-escaped occurrences of every registered secret
 * with `[REDACTED:<key_name>]`, even when split across arbitrary chunk boundaries.
 */
export class SecretRedactor {
  private readonly replacementByNeedle: Map<string, string>;
  private readonly regex?: RegExp;
  private readonly maxNeedleLength: number;

  constructor(entries: readonly RedactorSecretEntry[]) {
    const needles = new Map<string, string>();
    for (const entry of entries) {
      if (!entry.value) {
        continue;
      }
      const placeholder = `[REDACTED:${entry.keyName}]`;
      for (const variant of buildSecretVariants(entry.value)) {
        if (variant && !needles.has(variant)) {
          needles.set(variant, placeholder);
        }
      }
    }

    const sortedNeedles = [...needles.keys()].sort((a, b) => b.length - a.length);
    this.replacementByNeedle = needles;
    this.maxNeedleLength = sortedNeedles.length > 0 ? sortedNeedles[0].length : 0;
    if (sortedNeedles.length > 0) {
      this.regex = new RegExp(sortedNeedles.map(escapeRegex).join("|"), "g");
    }
  }

  /** Scrub a complete string in one shot. */
  redactString(text: string): string {
    if (!this.regex || !text) {
      return text;
    }
    this.regex.lastIndex = 0;
    return text.replace(this.regex, (matched) => this.replacementByNeedle.get(matched) ?? matched);
  }

  /** Create an independent stateful stream scrubber for one output stream (stdout or stderr). */
  createStreamScrubber(): StreamingRedactorSession {
    return new StreamingRedactorSession(this.regex, this.replacementByNeedle, this.maxNeedleLength);
  }
}

/** Stateful per-stream chunk scrubber preserving multi-byte UTF-8 and cross-chunk secret boundaries. */
export class StreamingRedactorSession {
  private readonly regex?: RegExp;
  private readonly replacementByNeedle: Map<string, string>;
  private readonly maxNeedleLength: number;
  private readonly decoder = new StringDecoder("utf8");
  private pending = "";

  constructor(regex: RegExp | undefined, replacementByNeedle: Map<string, string>, maxNeedleLength: number) {
    this.regex = regex;
    this.replacementByNeedle = replacementByNeedle;
    this.maxNeedleLength = maxNeedleLength;
  }

  /** Feed a raw Buffer or UTF-8 string chunk and return only text proven safe to emit. */
  push(chunk: Buffer | string): string {
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    if (!text) {
      return "";
    }
    if (!this.regex || this.maxNeedleLength === 0) {
      return text;
    }
    this.pending += text;
    return this.drainSafePrefix();
  }

  /** Flush any remaining buffered bytes/characters when the stream ends. */
  flush(): string {
    const tail = this.decoder.end();
    if (tail) {
      this.pending += tail;
    }
    const remaining = this.pending;
    this.pending = "";
    if (!remaining || !this.regex) {
      return remaining;
    }
    this.regex.lastIndex = 0;
    return remaining.replace(this.regex, (matched) => this.replacementByNeedle.get(matched) ?? matched);
  }

  private drainSafePrefix(): string {
    const regex = this.regex;
    if (!regex) {
      return "";
    }
    const keep = this.maxNeedleLength - 1;
    if (this.pending.length <= keep) {
      return "";
    }

    const safeBoundary = this.pending.length - keep;
    let cursor = 0;
    let stoppedAt = Number.POSITIVE_INFINITY;
    let out = "";

    regex.lastIndex = 0;
    for (;;) {
      const match = regex.exec(this.pending);
      if (!match) {
        break;
      }
      const matchIndex = match.index;
      // Only commit this match once enough characters follow it to rule out any longer needle starting here.
      if (matchIndex + this.maxNeedleLength > this.pending.length) {
        stoppedAt = matchIndex;
        break;
      }
      out += this.pending.slice(cursor, matchIndex);
      out += this.replacementByNeedle.get(match[0]) ?? match[0];
      cursor = matchIndex + match[0].length;
    }

    const emitUpTo = Math.max(cursor, Math.min(safeBoundary, stoppedAt));
    if (emitUpTo > cursor) {
      out += this.pending.slice(cursor, emitUpTo);
    }
    this.pending = this.pending.slice(emitUpTo);
    return out;
  }
}

/** Generate exact, URL-encoded, base64, base64url, and JSON-escaped variants for one secret value. */
export function buildSecretVariants(secret: string): string[] {
  const variants = new Set<string>();
  const add = (candidate: string): void => {
    if (candidate.length > 0) {
      variants.add(candidate);
    }
  };

  add(secret);

  const uriEncoded = encodeURIComponent(secret);
  add(uriEncoded);
  add(uriEncoded.replace(/%[0-9A-F]{2}/g, (seq) => seq.toLowerCase()));

  const rfc3986 = uriEncoded.replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  add(rfc3986);
  add(rfc3986.replace(/%[0-9A-F]{2}/g, (seq) => seq.toLowerCase()));

  const formEncoded = new URLSearchParams({ v: secret }).toString().slice(2);
  add(formEncoded);
  add(formEncoded.replace(/%[0-9A-F]{2}/g, (seq) => seq.toLowerCase()));

  const base64 = Buffer.from(secret, "utf8").toString("base64");
  add(base64);
  add(base64.replace(/=+$/g, ""));

  const base64url = Buffer.from(secret, "utf8").toString("base64url");
  add(base64url);

  const jsonEscaped = JSON.stringify(secret).slice(1, -1);
  add(jsonEscaped);

  return [...variants];
}

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Call `vault.list_keys` and return sanitized metadata only (never secret values). */
export async function listVaultKeys(
  config: OcVaultClientConfig,
  options: { scope?: OcVaultScope; folder?: string; fetcher?: OcVaultFetch } = {},
): Promise<{ scope?: string; items: VaultKeyListItem[] }> {
  const input: Record<string, string> = {};
  if (options.scope) {
    input.scope = options.scope;
  }
  const normalizedFolder = normalizeFolderPath(options.folder);
  if (normalizedFolder) {
    input.folder = normalizedFolder;
  }

  const data = await callVaultAction(config, "vault.list_keys", input, options.fetcher);
  const rawItems = Array.isArray(data.keys) ? data.keys : Array.isArray(data.items) ? data.items : [];
  const sanitized: VaultKeyListItem[] = [];

  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const item = raw as Record<string, unknown>;
    const name = typeof item.name === "string" ? item.name : "";
    const scope = isOcVaultScope(item.scope) ? item.scope : (options.scope ?? "personal");
    if (!name) {
      continue;
    }
    const folder = typeof item.folder === "string" ? normalizeFolderPath(item.folder) : "";
    const provider = typeof item.provider === "string" ? item.provider : "cloudflare_vault";
    const updated_at = typeof item.updated_at === "string" ? item.updated_at : "";
    const hint = typeof item.hint === "string" ? item.hint : "••••";
    const description = typeof item.description === "string" ? item.description : undefined;

    // Client-side folder filter fallback so `--folder` also works against servers predating folder metadata.
    if (normalizedFolder && !matchesFolderOrPathPrefix(folder, name, normalizedFolder)) {
      continue;
    }

    sanitized.push({
      name,
      scope,
      folder,
      provider,
      updated_at,
      hint,
      description,
    });
  }

  return {
    scope: typeof data.scope === "string" ? data.scope : options.scope,
    items: sanitized,
  };
}

function matchesFolderOrPathPrefix(folder: string, keyName: string, filterFolder: string): boolean {
  if (folder) {
    return folder === filterFolder || folder.startsWith(`${filterFolder}/`);
  }
  return keyName.startsWith(`${filterFolder}/`);
}

/** Canonical map key for deduplicating `(folder, keyName)` fetches within one CLI invocation. */
export function bindingLookupKey(binding: Pick<VaultEnvBinding, "folder" | "keyName">): string {
  return `${binding.folder ?? ""}\0${binding.keyName}`;
}

/** Human-readable display/redaction label for a secret binding (never includes secret plaintext). */
export function formatBindingLabel(binding: Pick<VaultEnvBinding, "folder" | "keyName">): string {
  return binding.folder ? `${binding.folder}/${binding.keyName}` : binding.keyName;
}

/** Call `vault.get_secret` for one named secret in the requested scope (and optional folder). */
export async function fetchVaultSecret(
  config: OcVaultClientConfig,
  scope: OcVaultScope,
  name: string,
  fetcher?: OcVaultFetch,
  folder?: string,
): Promise<{ name: string; scope: OcVaultScope; folder: string; value: string }> {
  const input: Record<string, string> = { scope, name };
  if (folder !== undefined) {
    input.folder = normalizeFolderPath(folder);
  }
  const data = await callVaultAction(config, "vault.get_secret", input, fetcher);
  if (typeof data.value !== "string") {
    throw new OcVaultError(`Vault returned an invalid payload for key '${name}'.`);
  }
  return {
    name: typeof data.name === "string" ? data.name : name,
    scope: isOcVaultScope(data.scope) ? data.scope : scope,
    folder: typeof data.folder === "string" ? normalizeFolderPath(data.folder) : (folder ?? ""),
    value: data.value,
  };
}

async function callVaultAction(
  config: OcVaultClientConfig,
  actionId: "vault.list_keys" | "vault.get_secret",
  input: Record<string, string>,
  fetcher: OcVaultFetch = fetch,
): Promise<Record<string, unknown>> {
  const url = `${config.origin}/v1/actions/${actionId}`;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${config.token}`,
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify({ input }),
    });
  } catch (error) {
    throw new OcVaultError(
      `Failed to connect to ${config.origin}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let payload: Record<string, unknown> = {};
  try {
    const text = await response.text();
    if (text) {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    }
  } catch {
    payload = {};
  }

  if (!response.ok || payload.ok === false) {
    const errorCode = typeof payload.errorCode === "string" ? payload.errorCode : `http_${response.status}`;
    const message =
      typeof payload.message === "string" ? payload.message : `Request failed with HTTP ${response.status}.`;
    const extraHint =
      errorCode === "vault_scope_forbidden"
        ? ` (Token source: ${config.tokenSource}. Create a scope-bound runtime token in ${config.origin}/tokens and store it in ~/.config/open-connector/vault.json with chmod 600.)`
        : errorCode === "vault_secret_ambiguous"
          ? " Pass --folder <path> (or --env VAR=folder/KEY) to select the exact environment or host."
          : "";
    throw new OcVaultError(`Vault API error (${response.status} ${errorCode}): ${message}${extraHint}`);
  }

  const data = payload.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new OcVaultError(`Vault API '${actionId}' returned an unexpected response envelope.`);
  }
  return data as Record<string, unknown>;
}

/** Format `vault.list_keys` metadata as an aligned plain-text table (never contains values). */
export function formatVaultListTable(items: readonly VaultKeyListItem[]): string {
  if (items.length === 0) {
    return "(no keys found)";
  }
  const headers = ["SCOPE", "FOLDER", "NAME", "PROVIDER", "HINT", "UPDATED"];
  const rows = items.map((item) => [
    item.scope,
    item.folder || "/",
    item.name,
    item.provider,
    item.hint,
    item.updated_at ? item.updated_at.slice(0, 19).replace("T", " ") + "Z" : "-",
  ]);
  const widths = headers.map((header, idx) => Math.max(header.length, ...rows.map((row) => row[idx].length)));
  const renderRow = (cols: readonly string[]): string =>
    cols.map((col, idx) => (idx === cols.length - 1 ? col : col.padEnd(widths[idx]))).join("  ");
  return [renderRow(headers), ...rows.map(renderRow)].join("\n");
}

/** Options for spawning a child command with injected secrets and live stdout/stderr redaction. */
export interface RunWithVaultSecretsOptions {
  command: readonly string[];
  envBindings: readonly VaultEnvBinding[];
  secretValuesByKey: ReadonlyMap<string, string>;
  baseEnv?: NodeJS.ProcessEnv;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
}

/**
 * Execute `command` with secrets injected strictly into child process memory,
 * scrubbing every secret variant from both stdout and stderr and preserving exit code.
 */
export async function runWithVaultSecrets(options: RunWithVaultSecretsOptions): Promise<number> {
  const [executable, ...args] = options.command;
  if (!executable) {
    throw new OcVaultError("Missing command to execute.", 2);
  }

  const childEnv: NodeJS.ProcessEnv = { ...(options.baseEnv ?? process.env) };
  const redactorEntries: RedactorSecretEntry[] = [];

  for (const binding of options.envBindings) {
    const lookupKey = bindingLookupKey(binding);
    const value = options.secretValuesByKey.get(lookupKey) ?? options.secretValuesByKey.get(binding.keyName);
    if (value === undefined) {
      throw new OcVaultError(`Missing fetched secret for key '${formatBindingLabel(binding)}'.`);
    }
    childEnv[binding.envVar] = value;
    redactorEntries.push({ keyName: formatBindingLabel(binding), value });
  }

  const redactor = new SecretRedactor(redactorEntries);
  const stdoutScrubber = redactor.createStreamScrubber();
  const stderrScrubber = redactor.createStreamScrubber();
  const outStream = options.stdout ?? process.stdout;
  const errStream = options.stderr ?? process.stderr;

  return await new Promise<number>((resolve, reject) => {
    const child = spawn(executable, args, {
      env: childEnv,
      stdio: ["inherit", "pipe", "pipe"],
    });

    const stdoutDone = new Promise<void>((done) => {
      child.stdout.on("data", (chunk: Buffer) => {
        const clean = stdoutScrubber.push(chunk);
        if (clean) {
          outStream.write(clean);
        }
      });
      child.stdout.on("end", () => {
        const tail = stdoutScrubber.flush();
        if (tail) {
          outStream.write(tail);
        }
        done();
      });
    });

    const stderrDone = new Promise<void>((done) => {
      child.stderr.on("data", (chunk: Buffer) => {
        const clean = stderrScrubber.push(chunk);
        if (clean) {
          errStream.write(clean);
        }
      });
      child.stderr.on("end", () => {
        const tail = stderrScrubber.flush();
        if (tail) {
          errStream.write(tail);
        }
        done();
      });
    });

    child.on("error", (error) => {
      reject(new OcVaultError(redactor.redactString(`Failed to execute '${executable}': ${error.message}`), 127));
    });

    child.on("close", (code, signal) => {
      void Promise.all([stdoutDone, stderrDone]).then(() => {
        if (typeof code === "number") {
          resolve(code);
          return;
        }
        resolve(signal ? 128 : 1);
      });
    });
  });
}

/** Return the CLI help text for `oc-vault`. */
export function getOcVaultHelpText(): string {
  return [
    "oc-vault — Zero-leak secret injector & output redactor for Open Connector Vault",
    "",
    "Usage:",
    "  oc-vault list [--scope personal|work] [--folder <path>] [--json] [--origin <url>]",
    "  oc-vault run --scope <personal|work> [--folder <path>] --env VAR[=key_name] [--env ...] -- <command...>",
    "",
    "Multi-env & multi-host examples:",
    "  oc-vault run --scope personal --folder apps/eatwhat/prod --env DATABASE_URL -- node migrate.mjs",
    "  oc-vault run --scope personal --folder board/hosts/mba-ny --env BOARD_OWNER_KEY -- ./sync.sh",
    '  oc-vault run --scope personal --env DATABASE_URL=apps/eatwhat/prod/DATABASE_URL -- psql "$DATABASE_URL"',
    "",
    "Auth config (checked in order):",
    "  1. Env vars: OC_VAULT_<SCOPE>_TOKEN, OC_VAULT_TOKEN, OOMOL_CONNECT_RUNTIME_TOKEN, OOMOL_CONNECT_ADMIN_TOKEN",
    `  2. Owner-only config file (~/${DEFAULT_OC_VAULT_CONFIG_REL}, chmod 600):`,
    '     { "origin": "https://open-connector.nicholasyan.site", "tokens": { "personal": "oct_...", "work": "oct_..." } }',
    "  3. Fallback: ~/.claude.json mcpServers.open-connector (must be scope-bound)",
    "",
    "Security:",
    "  - Secrets are fetched over HTTPS directly into child process memory (never written to disk).",
    "  - Exact, URL-encoded, base64, base64url, and JSON-escaped values are scrubbed from BOTH",
    "    stdout and stderr as [REDACTED:<key_name>].",
  ].join("\n");
}

/** Run the `oc-vault` CLI with injected I/O and fetch hooks (easy to test). */
export async function executeOcVaultCli(
  argv: readonly string[],
  io: {
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
    fetcher?: OcVaultFetch;
  } = {},
): Promise<number> {
  const out = io.stdout ?? process.stdout;
  const err = io.stderr ?? process.stderr;

  try {
    const parsed = parseOcVaultArgs(argv);
    if (parsed.kind === "help") {
      out.write(`${getOcVaultHelpText()}\n`);
      return 0;
    }

    if (parsed.kind === "list") {
      const config = resolveOcVaultConfig({
        scope: parsed.scope,
        originOverride: parsed.origin,
        env: io.env,
        homeDir: io.homeDir,
      });
      const result = await listVaultKeys(config, {
        scope: parsed.scope,
        folder: parsed.folder,
        fetcher: io.fetcher,
      });
      if (parsed.json) {
        out.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        out.write(`${formatVaultListTable(result.items)}\n`);
      }
      return 0;
    }

    const config = resolveOcVaultConfig({
      scope: parsed.scope,
      originOverride: parsed.origin,
      env: io.env,
      homeDir: io.homeDir,
    });
    const uniqueBindings = new Map<string, VaultEnvBinding>();
    for (const binding of parsed.bindings) {
      const key = bindingLookupKey(binding);
      if (!uniqueBindings.has(key)) {
        uniqueBindings.set(key, binding);
      }
    }
    const secretValuesByKey = new Map<string, string>();
    for (const [lookupKey, binding] of uniqueBindings) {
      const fetched = await fetchVaultSecret(config, parsed.scope, binding.keyName, io.fetcher, binding.folder);
      secretValuesByKey.set(lookupKey, fetched.value);
    }

    return await runWithVaultSecrets({
      command: parsed.command,
      envBindings: parsed.bindings,
      secretValuesByKey,
      baseEnv: io.env,
      stdout: out,
      stderr: err,
    });
  } catch (error) {
    const exitCode = error instanceof OcVaultError ? error.exitCode : 1;
    const message = error instanceof Error ? error.message : String(error);
    err.write(`oc-vault: ${message}\n`);
    return exitCode;
  }
}
