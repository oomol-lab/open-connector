import type { ExecutionResult } from "../../core/types.ts";

const maxNodes = 256;
const maxBytes = 16 * 1024;
const maxDepth = 4;
const maxStringLength = 256;
const maxArrayLength = 20;
const maxObjectKeys = 50;
const sensitiveKeyPattern =
  /access[-_]?key|account[-_]?key|api[-_]?key|authorization|client[-_]?secret|cookie|credential|password|private[-_]?key|refresh[-_]?token|secret|session|signature|token/i;
const sensitiveContextPattern = /(^|\.)(cookies?|credentials?|headers?|secrets?)(\.|$)/i;
const credentialValuePattern = /^(?:Basic|Bearer)\s+\S+|^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i;
const sensitiveUrlContextPattern = /callback|download|presigned|signed|temporary|webhook/i;
const urlWithAuthorityPattern = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;
const protocolRelativeBaseUrl = "relative://run-log.invalid";
const safeErrorMessages: Record<string, string> = {
  action_blocked: "The action was blocked by runtime policy.",
  authorization_failed: "The provider rejected authorization.",
  connection_not_found: "The requested connection was not found.",
  executor_unavailable: "The action executor is unavailable.",
  internal_error: "The action failed unexpectedly.",
  invalid_input: "The action input was invalid.",
  oauth_refresh_unavailable: "The OAuth credential could not be refreshed.",
  oauth_token_expired: "The OAuth credential has expired.",
  oauth_token_refresh_failed: "The OAuth credential could not be refreshed.",
  provider_error: "The provider request failed.",
  rate_limited: "The provider rate limit was reached.",
  execution_cancelled: "Action execution was cancelled; remote side effects may have completed.",
  scope_missing: "The SaaS account is missing required scopes.",
  credential_expired: "The SaaS account requires reauthorization.",
  insufficient_credit: "Execution has insufficient credit.",
  oauth_source_unavailable: "SaaS execution is unavailable.",
  oauth_source_unauthorized: "The SaaS project key was rejected.",
  oauth_source_protocol_error: "SaaS returned an incompatible response.",
  oauth_source_unsupported: "The SaaS connection does not support this action.",
  oauth_source_response_too_large: "The SaaS execution response exceeded the size limit.",
  vault_scope_forbidden: "Vault access is not permitted for the requested scope.",
  vault_secret_not_found: "The requested vault secret was not found.",
  vault_encryption_required: "Vault encryption is not configured on this runtime.",
  vault_decryption_failed: "The vault secret could not be decrypted.",
  vault_upstream_error: "The external vault upstream request failed.",
  vault_unavailable: "The vault service is unavailable.",
};

/** Most JSON Pointers one execution request may list in `redactInputPaths`. */
export const maxRedactInputPaths = 64;
// Walking the listed paths and matching summarized strings against their values cost their size,
// so past this budget the entry hides both summaries instead.
const maxRedactedNodes = 1024;
// Counted in UTF-16 code units, which is what matching costs.
const maxRedactedValueLength = 64 * 1024;

export type RedactInputPathsResult = { ok: true; paths: string[] | undefined } | { ok: false; message: string };

/**
 * What a run log summary hides beyond the built-in patterns: the input paths a
 * caller named, and every string found under them, which no summarized string
 * may contain.
 */
export interface RunLogSummaryOptions {
  redactPaths?: RedactedPathNode;
  redactValues?: readonly string[];
}

/** Summary options for one run log entry, resolved from the caller's `redactInputPaths`. */
export interface RunLogRedaction {
  input: RunLogSummaryOptions;
  output: RunLogSummaryOptions;
}

interface RedactedPathNode {
  redacted: boolean;
  children: Map<string, RedactedPathNode>;
}

interface SummaryState {
  nodes: number;
  values: readonly string[];
}

/**
 * Read the optional `redactInputPaths` of an execution request: RFC 6901 JSON
 * Pointers into the action input whose values the run log must hide.
 */
export function readRedactInputPaths(value: unknown): RedactInputPathsResult {
  if (value === undefined) {
    return { ok: true, paths: undefined };
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    return { ok: false, message: "redactInputPaths must be an array of JSON Pointer strings." };
  }
  if (value.length > maxRedactInputPaths) {
    return { ok: false, message: `redactInputPaths must not list more than ${maxRedactInputPaths} paths.` };
  }
  const invalid = value.findIndex((pointer) => parseJsonPointer(pointer) === undefined);
  if (invalid !== -1) {
    return { ok: false, message: `redactInputPaths[${invalid}] is not a JSON Pointer (RFC 6901).` };
  }
  return { ok: true, paths: value };
}

function hiddenRunLogRedaction(): RunLogRedaction {
  const hidden: RedactedPathNode = { redacted: true, children: new Map() };
  return { input: { redactPaths: hidden }, output: { redactPaths: hidden } };
}

/**
 * Resolve caller-named JSON Pointers against the action input. A pointer that
 * matches nothing is ignored; one that names an object or array hides all of it.
 * The output summary hides the strings found under the paths, not the paths.
 */
export function createRunLogRedaction(input: unknown, pointers: readonly string[] | undefined): RunLogRedaction {
  const root: RedactedPathNode = { redacted: false, children: new Map() };
  const values = new Set<string>();
  let remainingNodes = maxRedactedNodes;
  try {
    for (const pointer of new Set(pointers)) {
      // Entry points reject invalid pointers; hide the whole input if one slips through.
      const tokens = parseJsonPointer(pointer) ?? [];
      let node = root;
      for (const token of tokens) {
        let child = node.children.get(token);
        if (!child) {
          child = { redacted: false, children: new Map() };
          node.children.set(token, child);
        }
        node = child;
      }
      node.redacted = true;
      if (remainingNodes >= 0)
        remainingNodes = collectStrings(resolveJsonPointer(input, tokens), values, remainingNodes);
    }
  } catch {
    return hiddenRunLogRedaction();
  }
  const redactValues = [...values];
  if (remainingNodes < 0 || redactValues.reduce((length, value) => length + value.length, 0) > maxRedactedValueLength) {
    return hiddenRunLogRedaction();
  }
  return { input: { redactPaths: root, redactValues }, output: { redactValues } };
}

/** Return a bounded, redacted value suitable for run audit storage. */
export function summarizeForRunLog(value: unknown, options: RunLogSummaryOptions = {}): unknown {
  try {
    const state: SummaryState = {
      nodes: 0,
      values: options.redactValues ?? [],
    };
    const summary = summarize(value, [], 0, state, options.redactPaths);
    return new TextEncoder().encode(JSON.stringify(summary)).byteLength <= maxBytes ? summary : "[truncated]";
  } catch {
    return "[unavailable]";
  }
}

export function safeRunLogError(error: ExecutionResult["error"]): { errorCode?: string; errorMessage?: string } {
  if (!error) {
    return {};
  }
  return {
    errorCode: error.code,
    errorMessage: safeErrorMessages[error.code] ?? "Action execution failed.",
  };
}

function summarize(
  value: unknown,
  path: string[],
  depth: number,
  state: SummaryState,
  redactedPath: RedactedPathNode | undefined,
): unknown {
  if (redactedPath?.redacted) {
    return "[redacted]";
  }
  if (state.nodes >= maxNodes || depth > maxDepth) {
    return "[truncated]";
  }
  state.nodes += 1;

  if (typeof value === "string") {
    return summarizeString(value, path, state);
  }
  if (value == null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, maxArrayLength)
      .map((item, index) => summarize(item, path, depth + 1, state, redactedPath?.children.get(String(index))));
  }
  if (typeof value === "object") {
    return summarizeObject(value, path, depth, state, redactedPath);
  }
  return String(value);
}

function summarizeObject(
  value: object,
  path: string[],
  depth: number,
  state: SummaryState,
  redactedPath: RedactedPathNode | undefined,
): unknown {
  try {
    const prototype = Object.getPrototypeOf(value);
    if (ArrayBuffer.isView(value) || (prototype !== Object.prototype && prototype !== null)) {
      return "[unavailable]";
    }

    const entries: Array<[string, unknown]> = [];
    for (const key in value) {
      if (entries.length >= maxObjectKeys) break;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable) continue;
      const nextPath = [...path, key];
      if (key.length > maxBytes) {
        return "[truncated]";
      }
      if (containsRedactedValue(key, state)) {
        entries.push(["[redacted]", "[redacted]"]);
      } else if (sensitiveKeyPattern.test(key) || sensitiveContextPattern.test(nextPath.join("."))) {
        entries.push([key, "[redacted]"]);
      } else {
        entries.push([
          key,
          "value" in descriptor
            ? summarize(descriptor.value, nextPath, depth + 1, state, redactedPath?.children.get(key))
            : "[unavailable]",
        ]);
      }
    }
    return Object.fromEntries(entries);
  } catch {
    return "[unavailable]";
  }
}

function summarizeString(value: string, path: string[], state: SummaryState): string {
  // Only the first maxStringLength characters are kept, so a listed value can reach the log only by starting there.
  if (credentialValuePattern.test(value) || containsRedactedValue(value, state, maxStringLength)) {
    return "[redacted]";
  }
  if (urlWithAuthorityPattern.test(value)) {
    const urlSummary = summarizeUrl(value, path);
    if (urlSummary != null) {
      return containsRedactedValue(urlSummary, state) ? "[redacted]" : urlSummary;
    }
  }
  return value.length > maxStringLength ? `${value.slice(0, maxStringLength)}[truncated]` : value;
}

function containsRedactedValue(value: string, state: SummaryState, maxStartIndex = value.length): boolean {
  return state.values.some((redacted) => {
    const end = maxStartIndex + redacted.length - 1;
    return value.length <= end ? value.includes(redacted) : value.slice(0, end).includes(redacted);
  });
}

/** Split an RFC 6901 JSON Pointer into unescaped reference tokens, or return undefined when it is not one. */
function parseJsonPointer(pointer: string): string[] | undefined {
  if (pointer === "") {
    return [];
  }
  if (!pointer.startsWith("/")) {
    return undefined;
  }
  const tokens = pointer.slice(1).split("/");
  if (tokens.some((token) => /~(?![01])/.test(token))) {
    return undefined;
  }
  return tokens.map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function resolveJsonPointer(value: unknown, tokens: readonly string[]): unknown {
  let current = value;
  for (const token of tokens) {
    if (Array.isArray(current)) {
      current = /^(?:0|[1-9][0-9]*)$/.test(token) ? current[Number(token)] : undefined;
    } else {
      current = isPlainRecord(current) ? ownDataValue(current, token) : undefined;
    }
    if (current === undefined) {
      return undefined;
    }
  }
  return current;
}

/**
 * Collect every non-empty string inside a JSON value, iteratively so deep input cannot exhaust the
 * stack. Returns how many of `budget` nodes remain, or -1 once the value holds more than that.
 */
function collectStrings(value: unknown, strings: Set<string>, budget: number): number {
  const pending = [value];
  let remaining = budget;
  while (pending.length > 0) {
    const current = pending.pop();
    remaining -= 1;
    if (typeof current === "string") {
      if (current) strings.add(current);
    } else if (Array.isArray(current)) {
      if (current.length > remaining - pending.length) return -1;
      for (const item of current) pending.push(item);
    } else if (isPlainRecord(current)) {
      const keys = Object.keys(current);
      if (keys.length > remaining - pending.length) return -1;
      for (const key of keys) pending.push(ownDataValue(current, key));
    }
  }
  return remaining;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function ownDataValue(value: Record<string, unknown>, key: string): unknown {
  // Read only own data properties so redaction never runs a getter.
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}

function summarizeUrl(value: string, path: string[]): string | undefined {
  const protocolRelative = value.startsWith("//");
  try {
    const url = new URL(value, protocolRelative ? protocolRelativeBaseUrl : undefined);
    if (
      sensitiveUrlContextPattern.test(path.join(".")) ||
      [...url.searchParams.keys()].some((name) => sensitiveKeyPattern.test(name))
    ) {
      return "[redacted-url]";
    }
    if (protocolRelative) {
      return `//${url.host}`;
    }
    // Non-special schemes such as s3 have a null origin.
    return url.origin === "null" ? `${url.protocol}//${url.host}` : url.origin;
  } catch {
    // Preserve malformed values when their retained prefix has no known secret.
    if (sensitiveUrlContextPattern.test(path.join(".")) || hasUrlUserinfo(value) || hasSensitiveQueryKey(value)) {
      return "[redacted-url]";
    }
    return undefined;
  }
}

function hasUrlUserinfo(value: string): boolean {
  // Detects userinfo (user@ or user:pass@) inside the authority of a URL-like
  // string, even when the value as a whole cannot be parsed as a URL.
  const authorityStart = value.indexOf("://") + 3;
  for (let index = authorityStart; index < value.length; index += 1) {
    const character = value[index];
    if (character === "@") {
      return true;
    }
    if (character === "/" || character === "?" || character === "#") {
      return false;
    }
  }
  return false;
}

function hasSensitiveQueryKey(value: string): boolean {
  const visible = value.slice(0, maxStringLength);
  const queryStart = visible.indexOf("?");
  if (queryStart === -1) {
    return false;
  }
  for (const name of new URLSearchParams(visible.slice(queryStart + 1)).keys()) {
    if (sensitiveKeyPattern.test(name)) {
      return true;
    }
  }
  return false;
}
