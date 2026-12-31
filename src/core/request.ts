import type { TransitFileUpload, TransitFileWriter } from "./types.ts";

import { getProviderNetworkPolicy } from "./provider-network-policy.ts";

/**
 * Query parameter values accepted by provider HTTP helpers.
 */
export type QueryValue = string | number | boolean | null | undefined;

/**
 * Convert defined scalar values into URL query strings.
 *
 * Empty strings, null, and undefined are omitted because provider list APIs
 * usually treat them as absent filters rather than meaningful values.
 */
export function queryParams(input: Record<string, QueryValue>): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null || value === "") {
      continue;
    }
    output[key] = String(value);
  }
  return output;
}

/**
 * Convert boolean query flags where true is encoded as "1" and false as "0".
 */
export function queryFlag(value: boolean | undefined): string | undefined {
  return value === undefined ? undefined : value ? "1" : "0";
}

/**
 * Encode one provider path segment after converting provider input to string.
 */
export function encodePathSegment(value: unknown): string {
  return encodeURIComponent(String(value));
}

/**
 * Report whether a URL path (query and fragment are ignored) contains a dot segment that an
 * upstream could use to leave the path prefix a proxy endpoint was checked against.
 *
 * Each `/`-separated segment is percent-decoded once and then split again on `/` and `\`;
 * any resulting `.` or `..` counts as traversal. WHATWG URL joining keeps `%2F` encoded, so
 * `..%2F..%2Fv3` would otherwise reach upstreams that decode `%2F` before normalizing the
 * path. An encoded separator inside an ordinary segment, such as GitLab's
 * `projects/group%2Fproject`, still passes. Malformed percent encoding counts as traversal
 * because how an upstream decodes it is undefined.
 */
export function hasPathTraversalSegment(path: string): boolean {
  const pathname = path.split(/[?#]/u)[0]!;
  for (const segment of pathname.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    if (decoded.split(/[/\\]/u).some((part) => part === "." || part === "..")) {
      return true;
    }
  }
  return false;
}

/**
 * Return a shallow JSON object without undefined values.
 */
export function jsonObject(input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) {
      output[key] = value;
    }
  }
  return output;
}

/**
 * Return JSON-compatible data with undefined object properties removed at every
 * depth. Array slots are preserved because provider APIs often treat array
 * position as meaningful.
 */
export function compactJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => compactJson(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, child]) => child !== undefined)
      .map(([key, child]) => [key, compactJson(child)]),
  );
}

interface BoundedResponseBytesOptions {
  maxBytes: number;
  fieldName: string;
  createError: (message: string) => Error;
  signal?: AbortSignal;
}

// Cap Content-Length preallocation so an untrusted header cannot reserve huge memory before bytes arrive.
const maxPreallocatedContentLengthBytes = 1024 * 1024;

/**
 * Read a response body into memory while enforcing a byte limit.
 */
export async function readBoundedResponseBytes(
  response: Response,
  options: BoundedResponseBytesOptions,
): Promise<Uint8Array<ArrayBuffer>> {
  options.signal?.throwIfAborted();
  const contentLength = parseContentLength(response.headers.get("content-length"));
  if (contentLength !== undefined) {
    if (contentLength > options.maxBytes) {
      void response.body?.cancel().catch(() => undefined);
    }
    assertMaxBytes(contentLength, options);
  }

  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    assertMaxBytes(bytes.byteLength, options);
    return bytes;
  }

  const reader = response.body.getReader();
  const abort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  let preallocated: Uint8Array<ArrayBuffer> | undefined;
  let chunks: Uint8Array<ArrayBuffer>[] | undefined;
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      options.signal?.throwIfAborted();
      if (done) {
        break;
      }
      const nextTotal = totalBytes + value.byteLength;
      if (nextTotal > options.maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw options.createError(`${options.fieldName} exceeds ${options.maxBytes} bytes`);
      }
      if (!preallocated && !chunks) {
        // Defer allocation until the first chunk arrives; return lone chunks zero-copy.
        if (
          contentLength !== undefined &&
          contentLength > value.byteLength &&
          contentLength <= maxPreallocatedContentLengthBytes
        ) {
          preallocated = new Uint8Array(contentLength);
          preallocated.set(value, 0);
        } else {
          chunks = [value];
        }
      } else if (preallocated) {
        if (nextTotal <= preallocated.byteLength) {
          preallocated.set(value, totalBytes);
        } else {
          // Upstream sent more bytes than declared in Content-Length; switch to chunked growth.
          chunks = [preallocated.slice(0, totalBytes), value];
          preallocated = undefined;
        }
      } else {
        chunks!.push(value);
      }
      totalBytes = nextTotal;
    }
  } finally {
    options.signal?.removeEventListener("abort", abort);
    reader.releaseLock();
  }

  if (preallocated) {
    // Copy to exact length on early close so callers never retain an oversized backing buffer.
    return totalBytes === preallocated.byteLength ? preallocated : preallocated.slice(0, totalBytes);
  }
  if (!chunks || chunks.length === 0) {
    return new Uint8Array(0);
  }
  if (chunks.length === 1) {
    return chunks[0]!;
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

interface TransitResponseOptions {
  /** Optional provider limit, further bounded by the storage limit. */
  maxBytes?: number;
  /** Name the stored transit file carries. */
  name: string;
  mimeType: string;
  /** Used in the size-limit error, as in {@link readBoundedResponseBytes}. */
  fieldName: string;
  createError: (message: string) => Error;
  signal?: AbortSignal;
}

/**
 * Store a provider download in transit storage without holding it in memory.
 *
 * A backend that accepts unknown-length streams (the filesystem store) gets the
 * response body piped straight to disk, so memory stays flat whatever the file
 * size or the number of concurrent downloads; the store enforces `maxBytes` as
 * the bytes arrive. Any other backend keeps the buffered path, bounded exactly
 * as before.
 */
export async function storeResponseInTransit(
  response: Response,
  transitFiles: TransitFileWriter,
  options: TransitResponseOptions,
): Promise<TransitFileUpload> {
  const limits: BoundedResponseBytesOptions = {
    maxBytes: Math.min(transitFiles.maxBytes, options.maxBytes ?? transitFiles.maxBytes),
    fieldName: options.fieldName,
    createError: options.createError,
    signal: options.signal,
  };
  // `File.type` lower-cases the type and empties it entirely when any code
  // point falls outside U+0020–U+007E. Mirror that so the streamed path stores
  // exactly what the buffered path does, whatever the server sent.
  const mimeType = /[^\u0020-\u007e]/.test(options.mimeType) ? "" : options.mimeType.toLowerCase();
  if (!transitFiles.createFromStream || !response.body) {
    const bytes = await readBoundedResponseBytes(response, limits);
    return await transitFiles.create(new File([Uint8Array.from(bytes)], options.name, { type: mimeType }));
  }
  options.signal?.throwIfAborted();
  const contentLength = parseContentLength(response.headers.get("content-length"));
  if (contentLength !== undefined && contentLength > limits.maxBytes) {
    void response.body.cancel().catch(() => undefined);
    assertMaxBytes(contentLength, limits);
  }
  let size = 0;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        options.signal?.throwIfAborted();
        size += chunk.byteLength;
        assertMaxBytes(size, limits);
        controller.enqueue(chunk);
      },
    }),
    { signal: options.signal },
  );
  try {
    return await transitFiles.createFromStream({
      body,
      name: options.name.toWellFormed(),
      mimeType,
      signal: options.signal,
    });
  } catch (error) {
    // The store reports an over-limit stream as its own `file_too_large`;
    // callers keep seeing the error they chose, as on the buffered path.
    if ((error as { code?: unknown } | null)?.code === "file_too_large") {
      throw options.createError(`${options.fieldName} exceeds ${limits.maxBytes} bytes`);
    }
    throw error;
  }
}

// Egress targets are classified into three tiers for the SSRF guard:
//
//   - "reserved" (localHostnames, cloudMetadataHostnames, localHostnameSuffixes,
//     reservedIpv4Cidrs, reservedIpv6Cidrs): loopback, link-local, cloud-metadata,
//     multicast, and other unsafe special-use ranges. ALWAYS blocked — the
//     private-network opt-in never unblocks these, because they are the classic
//     SSRF escalation targets ("don't let the deployment attack itself").
//   - "VPN-mapped" (vpnMappedIpv4Cidrs): benchmark address space used by some
//     zero-trust VPNs to tunnel public SaaS traffic. Blocked by default, but a
//     deployment may allow it for explicitly trusted hostnames.
//   - "private" (privateHostnameSuffixes, privateIpv4Cidrs, privateIpv6Cidrs):
//     RFC 1918 / CGNAT / IPv6 ULA LAN ranges and private hostname suffixes.
//     Blocked by default, but reachable once a self-hosted deployment opts in via
//     OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK (see isPrivateNetworkAccessAllowed).
//
// So the flag toggles LAN/private-network reachability only; loopback and
// link-local/metadata stay blocked in both states.

// Always blocked: names that resolve to loopback, regardless of the flag.
const localHostnames = new Set(["localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback"]);
// Always blocked: cloud instance-metadata endpoints (prime SSRF escalation targets).
const cloudMetadataHostnames = new Set([
  "instance-data.ec2.internal",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
]);
// Always blocked: .localhost (RFC 6761 loopback) and the localhost.localdomain alias.
const localHostnameSuffixes = [".localhost", ".localdomain"];
// Flag-gated: private hostname suffixes with mixed standards status — .local (mDNS special-use,
// RFC 6762), .internal (ICANN 2024 private-use reservation), .home/.lan (convention only).
// Reachable only with the private-network opt-in.
const privateHostnameSuffixes = [".local", ".internal", ".home", ".lan"];
// Flag-gated: RFC 1918 private-use (10/8, 172.16/12, 192.168/16) + RFC 6598 CGNAT (100.64/10).
const privateIpv4Cidrs: Array<[number, number]> = [
  [ipv4ToNumber("10.0.0.0"), 8],
  [ipv4ToNumber("100.64.0.0"), 10],
  [ipv4ToNumber("172.16.0.0"), 12],
  [ipv4ToNumber("192.168.0.0"), 16],
];
// Always blocked (opt-in never unblocks these): this-network (0/8), loopback (127/8),
// link-local incl. the 169.254.169.254 metadata host (169.254/16), IANA protocol/documentation
// blocks, multicast (224/4), and future-use (240/4). 100.100.100.200/32 is the Alibaba
// Cloud metadata endpoint — it sits inside CGNAT (100.64/10) but is pinned here so it stays
// blocked even after opting into private networks. 168.63.129.16/32 is the Azure platform
// endpoint (WireServer) that serves VM agent and extension configuration; it is a public
// address reachable only from inside Azure, so no range above covers it.
const reservedIpv4Cidrs: Array<[number, number]> = [
  [ipv4ToNumber("0.0.0.0"), 8],
  [ipv4ToNumber("100.100.100.200"), 32],
  [ipv4ToNumber("127.0.0.0"), 8],
  [ipv4ToNumber("168.63.129.16"), 32],
  [ipv4ToNumber("169.254.0.0"), 16],
  [ipv4ToNumber("192.0.0.0"), 24],
  [ipv4ToNumber("192.0.2.0"), 24],
  [ipv4ToNumber("198.51.100.0"), 24],
  [ipv4ToNumber("203.0.113.0"), 24],
  [ipv4ToNumber("224.0.0.0"), 4],
  [ipv4ToNumber("240.0.0.0"), 4],
];
// Trusted-host only: RFC 2544 benchmark space used by aTrust/EasyConnect-class VPNs to map
// public SaaS hostnames into locally routed addresses.
const vpnMappedIpv4Cidrs: Array<[number, number]> = [[ipv4ToNumber("198.18.0.0"), 15]];
// Always blocked: unspecified/loopback (::, ::1), link-local (fe80::/10), the IPv6 metadata
// endpoints of AWS (fd00:ec2::254), Google Cloud (fd20:ce::254), and Oracle Cloud
// (fd00:c1::a9fe:a9fe, used by IPv6-only instances), which sit inside the flag-gated ULA range,
// multicast (ff00::/8), plus discard, documentation, benchmark, and other special-purpose IPv6
// ranges (RFC 6890 registry).
const reservedIpv6Cidrs: Array<[Uint8Array, number]> = [
  [ipv6ToBytes("::"), 128],
  [ipv6ToBytes("::1"), 128],
  [ipv6ToBytes("100::"), 64],
  [ipv6ToBytes("100:0:0:1::"), 64],
  [ipv6ToBytes("64:ff9b:1::"), 48],
  [ipv6ToBytes("2001:2::"), 48],
  [ipv6ToBytes("2001:db8::"), 32],
  [ipv6ToBytes("3fff::"), 20],
  [ipv6ToBytes("5f00::"), 16],
  [ipv6ToBytes("fd00:c1::a9fe:a9fe"), 128],
  [ipv6ToBytes("fd00:ec2::254"), 128],
  [ipv6ToBytes("fd20:ce::254"), 128],
  [ipv6ToBytes("fe80::"), 10],
  [ipv6ToBytes("ff00::"), 8],
];
// Flag-gated: IPv6 ULA (fc00::/7, RFC 4193) and deprecated site-local (fec0::/10, RFC 3879).
// Only reached via the resolved-address path — assertPublicHttpUrl rejects every literal IPv6 URL.
const privateIpv6Cidrs: Array<[Uint8Array, number]> = [
  [ipv6ToBytes("fc00::"), 7],
  [ipv6ToBytes("fec0::"), 10],
];
/** IPv6 ranges that embed an IPv4 address checked against the IPv4 policy: [prefix, bits, v4 byte offset]. */
const ipv4EmbeddedIpv6Cidrs: Array<[Uint8Array, number, number]> = [
  [ipv6ToBytes("::ffff:0:0"), 96, 12],
  [ipv6ToBytes("64:ff9b::"), 96, 12],
  [ipv6ToBytes("2002::"), 16, 2],
];

interface PublicHttpUrlOptions {
  fieldName: string;
  createError: (message: string) => Error;
  /** Allow RFC 1918, shared-address-space, and private hostname targets while retaining reserved-target guards. */
  allowPrivateNetwork?: boolean;
}

/**
 * Read the active asynchronous runtime context’s private-network permission.
 * Self-hosted providers opt into this permission through their URL and transport guards.
 *
 * Off by default so a shared/multi-tenant runtime keeps a public-only SSRF guard
 * and a tenant cannot turn a self-hosted connection into an SSRF pivot into the
 * operator's internal network. Single-tenant, self-hosted operators enable it
 * through the `OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK` environment variable.
 *
 * Even when enabled, reserved, loopback, link-local, cloud-metadata, multicast,
 * and IPv6 targets remain blocked by {@link assertPublicHttpUrl}.
 */
export function isPrivateNetworkAccessAllowed(): boolean {
  return getProviderNetworkPolicy().allowPrivateNetwork ?? false;
}

/** Parse the `OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK` flag; only explicit truthy values enable it. */
export function parsePrivateNetworkAccessFlag(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

/**
 * Whether the active runtime trusts this hostname's private or VPN-mapped DNS answers.
 * No hosts are trusted outside a configured runtime context.
 *
 * An entry starting with `.` matches the domain and its subdomains; other entries
 * match exactly. The exception applies only to DNS answers, not literal IP URLs.
 * It supports corporate VPNs that map public domains into private or benchmark
 * ranges. Loopback, link-local, cloud-metadata and other unsafe addresses remain blocked.
 */
export function isEgressTrustedHost(hostname: string): boolean {
  const egressTrustedHosts = getProviderNetworkPolicy().trustedHosts ?? [];
  if (egressTrustedHosts.length === 0) {
    return false;
  }
  const host = normalizeTrustedHostEntry(hostname);
  if (host.length === 0) {
    return false;
  }
  return egressTrustedHosts.some((entry) =>
    entry.startsWith(".") ? host === entry.slice(1) || host.endsWith(entry) : host === entry,
  );
}

/**
 * Parse the `OOMOL_CONNECT_EGRESS_TRUSTED_HOSTS` flag: a comma-separated
 * host list, e.g. `".feishu.cn,.larksuite.com,api.example.com"`. Blank entries
 * are dropped so a trailing comma cannot produce an entry that matches nothing
 * (or, worse, everything).
 */
export function parseEgressTrustedHosts(value: string | undefined): string[] {
  if (value === undefined) {
    return [];
  }
  return value
    .split(",")
    .map(normalizeTrustedHostEntry)
    .filter((entry) => entry.length > 0 && entry !== ".");
}

/** Lowercase, trim, and drop a fully-qualified trailing dot so entries and hosts compare equal. */
function normalizeTrustedHostEntry(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

/**
 * Parse a user-supplied URL and reject unsafe network targets.
 *
 * This is a local runtime SSRF guard for provider actions that fetch remote
 * user-supplied content before uploading it to an upstream provider. Callers
 * may explicitly allow private networks for trusted self-hosted services, but
 * loopback, link-local, reserved, multicast, and IPv6 targets remain blocked.
 */
export function assertPublicHttpUrl(value: string, options: PublicHttpUrlOptions): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw options.createError(`${options.fieldName} must be a valid URL`);
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw options.createError(`${options.fieldName} must use http or https`);
  }

  const hostname = normalizeHostname(url.hostname);
  if (cloudMetadataHostnames.has(hostname)) {
    throw options.createError(`${options.fieldName} must not target cloud metadata hosts`);
  }
  if (localHostnames.has(hostname) || localHostnameSuffixes.some((suffix) => hostname.endsWith(suffix))) {
    throw options.createError(`${options.fieldName} must not target local hosts`);
  }
  if (!options.allowPrivateNetwork && privateHostnameSuffixes.some((suffix) => hostname.endsWith(suffix))) {
    throw options.createError(`${options.fieldName} must not target local hosts`);
  }

  const ipv4 = parseIpv4(hostname);
  if (ipv4 !== undefined && isAddressClassBlocked(classifyIpv4(ipv4), options.allowPrivateNetwork === true)) {
    throw options.createError(`${options.fieldName} must not target private or reserved IP addresses`);
  }

  if (hostname.includes(":")) {
    throw options.createError(`${options.fieldName} must not target IPv6 addresses`);
  }

  if (hostname !== url.hostname) {
    url.hostname = hostname;
  }
  return url;
}

export type IpAddressClass = "public" | "private" | "vpn-mapped" | "always-blocked";

/**
 * Classify one resolved IPv4 or IPv6 address for the shared egress policy.
 *
 * IPv6 ranges that embed an IPv4 address (v4-mapped, NAT64, 6to4, Teredo)
 * inherit the embedded IPv4 classification. Unparseable input fails closed.
 */
export function classifyIpAddress(address: string): IpAddressClass {
  const ipv4 = parseIpv4(address);
  if (ipv4 !== undefined) {
    return classifyIpv4(ipv4);
  }

  const ipv6 = parseIpv6(address);
  if (ipv6 === undefined) {
    return "always-blocked";
  }
  if (reservedIpv6Cidrs.some(([network, bits]) => ipv6InCidr(ipv6, network, bits))) {
    return "always-blocked";
  }
  if (privateIpv6Cidrs.some(([network, bits]) => ipv6InCidr(ipv6, network, bits))) {
    return "private";
  }
  for (const [network, bits, offset] of ipv4EmbeddedIpv6Cidrs) {
    if (ipv6InCidr(ipv6, network, bits)) {
      return classifyIpv4(readIpv4At(ipv6, offset));
    }
  }
  const teredo = classifyTeredoIpv6(ipv6);
  if (teredo !== undefined) {
    return teredo;
  }
  return "public";
}

/**
 * Return whether a resolved IP address is blocked by the default egress policy.
 *
 * This complements {@link assertPublicHttpUrl}: the URL guard validates literal
 * hostnames before a request, while this check validates the addresses a
 * hostname actually resolves to. Private addresses may be enabled explicitly;
 * VPN-mapped and always-blocked ranges remain closed here.
 */
export function isBlockedIpAddress(address: string, allowPrivateNetwork = false): boolean {
  return isAddressClassBlocked(classifyIpAddress(address), allowPrivateNetwork);
}

/**
 * Whether a hostname is a canonical dotted-decimal IPv4 literal (each octet
 * 0-255), matching exactly what {@link assertPublicHttpUrl} validates as a
 * literal IPv4. Callers use this to decide a hostname is already an
 * address-validated literal and does not need DNS resolution — it must not
 * over-match looser numeric forms (octal, out-of-range) that resolvers would
 * still interpret as an address.
 */
export function isIpv4Address(hostname: string): boolean {
  return parseIpv4(hostname) !== undefined;
}

/**
 * Whether a string parses as an IPv4 or IPv6 address literal. Callers use this
 * to tell real addresses apart from other strings a resolver may hand back, so
 * {@link isBlockedIpAddress}'s "unparseable is blocked" rule only ever judges
 * values that were meant to be addresses.
 */
export function isIpAddress(value: string): boolean {
  return parseIpv4(value) !== undefined || parseIpv6(value) !== undefined;
}

function readIpv4At(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
}

/**
 * Teredo (RFC 4380, `2001:0000::/32`) embeds a server IPv4 and an obfuscated
 * client IPv4 (last 32 bits XOR `0xffffffff`). Classify as the stricter of the
 * two so a crafted Teredo address cannot hide IMDS or RFC 1918 behind a public
 * 6-in-4 prefix.
 */
function classifyTeredoIpv6(ipv6: Uint8Array): IpAddressClass | undefined {
  if (ipv6[0] !== 0x20 || ipv6[1] !== 0x01 || ipv6[2] !== 0x00 || ipv6[3] !== 0x00) {
    return undefined;
  }
  return stricterIpAddressClass(classifyIpv4(readIpv4At(ipv6, 4)), classifyIpv4(readIpv4At(ipv6, 12) ^ 0xffffffff));
}

function stricterIpAddressClass(left: IpAddressClass, right: IpAddressClass): IpAddressClass {
  const rank: Record<IpAddressClass, number> = {
    "public": 0,
    "private": 1,
    "vpn-mapped": 2,
    "always-blocked": 3,
  };
  return rank[left] >= rank[right] ? left : right;
}

function classifyIpv4(value: number): IpAddressClass {
  if (reservedIpv4Cidrs.some(([network, bits]) => ipv4InCidr(value, network, bits))) {
    return "always-blocked";
  }
  if (vpnMappedIpv4Cidrs.some(([network, bits]) => ipv4InCidr(value, network, bits))) {
    return "vpn-mapped";
  }
  if (privateIpv4Cidrs.some(([network, bits]) => ipv4InCidr(value, network, bits))) {
    return "private";
  }
  return "public";
}

function isAddressClassBlocked(addressClass: IpAddressClass, allowPrivateNetwork: boolean): boolean {
  return (
    addressClass === "always-blocked" ||
    addressClass === "vpn-mapped" ||
    (!allowPrivateNetwork && addressClass === "private")
  );
}

function normalizeHostname(value: string): string {
  let hostname = value.toLowerCase();
  while (hostname.endsWith(".")) {
    hostname = hostname.slice(0, -1);
  }
  return hostname;
}

function parseIpv4(hostname: string): number | undefined {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return undefined;
  }

  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return undefined;
    }
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      return undefined;
    }
    value = (value << 8) + octet;
  }

  return value >>> 0;
}

function parseIpv6(value: string): Uint8Array | undefined {
  let input = value.toLowerCase();
  const zoneIndex = input.indexOf("%");
  if (zoneIndex !== -1) {
    input = input.slice(0, zoneIndex);
  }
  if (input.startsWith("[") && input.endsWith("]")) {
    input = input.slice(1, -1);
  }
  if (!input.includes(":")) {
    return undefined;
  }

  let head = input;
  let tail = "";
  const compressedIndex = input.indexOf("::");
  if (compressedIndex !== -1) {
    if (input.includes("::", compressedIndex + 1)) {
      return undefined;
    }
    head = input.slice(0, compressedIndex);
    tail = input.slice(compressedIndex + 2);
  }

  const headWords = parseIpv6Words(head);
  const tailWords = parseIpv6Words(tail);
  if (headWords === undefined || tailWords === undefined) {
    return undefined;
  }
  const missing = 8 - headWords.length - tailWords.length;
  if (compressedIndex === -1 ? headWords.length !== 8 : missing < 1) {
    return undefined;
  }

  const words =
    compressedIndex === -1 ? headWords : [...headWords, ...new Array<number>(missing).fill(0), ...tailWords];
  const bytes = new Uint8Array(16);
  for (const [index, word] of words.entries()) {
    bytes[index * 2] = word >>> 8;
    bytes[index * 2 + 1] = word & 0xff;
  }
  return bytes;
}

function parseIpv6Words(value: string): number[] | undefined {
  if (value === "") {
    return [];
  }

  const words: number[] = [];
  const parts = value.split(":");
  for (const [index, part] of parts.entries()) {
    if (part.includes(".")) {
      if (index !== parts.length - 1) {
        return undefined;
      }
      const ipv4 = parseIpv4(part);
      if (ipv4 === undefined) {
        return undefined;
      }
      words.push(ipv4 >>> 16, ipv4 & 0xffff);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/u.test(part)) {
      return undefined;
    }
    words.push(Number.parseInt(part, 16));
  }
  return words;
}

function ipv6ToBytes(value: string): Uint8Array {
  const parsed = parseIpv6(value);
  if (parsed === undefined) {
    throw new Error(`invalid IPv6 CIDR base: ${value}`);
  }
  return parsed;
}

function ipv6InCidr(value: Uint8Array, network: Uint8Array, bits: number): boolean {
  const fullBytes = Math.floor(bits / 8);
  for (let index = 0; index < fullBytes; index++) {
    if (value[index] !== network[index]) {
      return false;
    }
  }
  const remainderBits = bits % 8;
  if (remainderBits === 0) {
    return true;
  }
  const mask = (0xff << (8 - remainderBits)) & 0xff;
  return (value[fullBytes]! & mask) === (network[fullBytes]! & mask);
}

export function parseContentLength(value: string | null): number | undefined {
  if (!value || !/^\d+$/.test(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function assertMaxBytes(byteLength: number, options: BoundedResponseBytesOptions): void {
  if (byteLength > options.maxBytes) {
    throw options.createError(`${options.fieldName} exceeds ${options.maxBytes} bytes`);
  }
}

function ipv4ToNumber(value: string): number {
  const parsed = parseIpv4(value);
  if (parsed === undefined) {
    throw new Error(`invalid IPv4 CIDR base: ${value}`);
  }
  return parsed;
}

function ipv4InCidr(value: number, network: number, bits: number): boolean {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (value & mask) === (network & mask);
}
