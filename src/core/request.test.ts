import { describe, expect, it } from "vitest";
import { withProviderNetworkPolicy } from "./provider-network-policy.ts";
import {
  assertPublicHttpUrl,
  classifyIpAddress,
  hasPathTraversalSegment,
  isBlockedIpAddress,
  isEgressTrustedHost,
  isIpAddress,
  isIpv4Address,
  isPrivateNetworkAccessAllowed,
  parseEgressTrustedHosts,
  parsePrivateNetworkAccessFlag,
  readBoundedResponseBytes,
  storeResponseInTransit,
} from "./request.ts";

it.each([undefined, "2"])(
  "rejects oversized bodies without awaiting stream cancellation (Content-Length: %s)",
  async (contentLength) => {
    let cancelled = false;
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(2));
        },
        cancel() {
          cancelled = true;
          return new Promise<void>(() => {});
        },
      }),
      { headers: contentLength === undefined ? undefined : { "content-length": contentLength } },
    );
    await expect(
      readBoundedResponseBytes(response, {
        maxBytes: 1,
        fieldName: "response",
        createError: (message) => new Error(message),
      }),
    ).rejects.toThrow("response exceeds 1 bytes");
    expect(cancelled).toBe(true);
  },
  1000,
);

describe("readBoundedResponseBytes", () => {
  it("reads multi-chunk bodies with an exact Content-Length into a preallocated buffer", async () => {
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
          controller.enqueue(new Uint8Array([3, 4, 5]));
          controller.close();
        },
      }),
      { headers: { "content-length": "5" } },
    );

    const bytes = await readBoundedResponseBytes(response, {
      maxBytes: 10,
      fieldName: "response",
      createError: (message) => new Error(message),
    });
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4, 5]);
  });

  it("truncates to actual length when upstream ends before the declared Content-Length", async () => {
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([7, 8]));
          controller.close();
        },
      }),
      { headers: { "content-length": "10" } },
    );

    const bytes = await readBoundedResponseBytes(response, {
      maxBytes: 10,
      fieldName: "response",
      createError: (message) => new Error(message),
    });
    expect(Array.from(bytes)).toEqual([7, 8]);
    expect(bytes.buffer.byteLength).toBe(2);
  });

  it("does not preallocate oversized Content-Length buffers above the threshold", async () => {
    const chunk = new Uint8Array([4, 5]);
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(chunk);
          controller.close();
        },
      }),
      { headers: { "content-length": String(2 * 1024 * 1024) } },
    );

    const bytes = await readBoundedResponseBytes(response, {
      maxBytes: 4 * 1024 * 1024,
      fieldName: "response",
      createError: (message) => new Error(message),
    });
    expect(bytes).toBe(chunk);
    expect(bytes.buffer.byteLength).toBe(2);
  });

  it("falls back to chunked growth when upstream exceeds Content-Length within maxBytes", async () => {
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
          controller.enqueue(new Uint8Array([3, 4]));
          controller.close();
        },
      }),
      { headers: { "content-length": "2" } },
    );

    const bytes = await readBoundedResponseBytes(response, {
      maxBytes: 10,
      fieldName: "response",
      createError: (message) => new Error(message),
    });
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
  });

  it("returns a single chunk without copying when Content-Length is absent", async () => {
    const chunk = new Uint8Array([9, 10, 11]);
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(chunk);
          controller.close();
        },
      }),
    );

    const bytes = await readBoundedResponseBytes(response, {
      maxBytes: 10,
      fieldName: "response",
      createError: (message) => new Error(message),
    });
    expect(bytes).toBe(chunk);
  });
});

describe("assertPublicHttpUrl", () => {
  it("canonicalizes public hostnames with trailing dots", () => {
    expect(readPublicUrl("https://example.com./path").host).toBe("example.com");
  });

  it("rejects local hostnames with trailing dots", () => {
    expect(() => readPublicUrl("https://localhost./")).toThrow("target local hosts");
  });

  it("rejects local and private IPv4 address forms normalized by URL parsing", () => {
    for (const value of ["https://127.1/", "https://0177.0.0.1/", "https://2130706433/", "https://10.0.0.1/"]) {
      expect(() => readPublicUrl(value)).toThrow("private or reserved IP addresses");
    }
  });

  it("rejects internal hostname suffixes", () => {
    for (const value of [
      "https://router.local/",
      "https://service.internal/",
      "https://nas.lan/",
      "https://box.home/",
    ]) {
      expect(() => readPublicUrl(value)).toThrow("target local hosts");
    }
  });

  it("rejects known cloud metadata hostnames even when private networks are allowed", () => {
    for (const value of [
      "http://instance-data.ec2.internal/",
      "http://metadata/",
      "http://metadata.google.internal/",
      "http://metadata.google.internal./",
      "http://metadata.goog/",
    ]) {
      expect(() => readPublicUrl(value)).toThrow("cloud metadata hosts");
      expect(() => readPublicUrl(value, true)).toThrow("cloud metadata hosts");
    }
  });

  it("rejects IPv6 targets", () => {
    expect(() => readPublicUrl("https://[::1]/")).toThrow("target IPv6 addresses");
  });

  it("allows explicitly trusted private and overlay network targets", () => {
    for (const value of [
      "http://10.0.0.1:3000/",
      "http://100.64.0.1:3000/",
      "http://172.16.0.1:3000/",
      "http://192.168.0.1:3000/",
      "https://192.168.0.1:3000/",
      "http://dokploy.internal:3000/",
      "http://router.local:3000/",
      "http://box.home:3000/",
      "http://nas.lan:3000/",
    ]) {
      expect(readPublicUrl(value, true).toString()).toBe(value);
    }
  });

  it("keeps unsafe targets blocked when private networks are allowed", () => {
    for (const value of [
      "http://localhost:3000/",
      "http://service.localhost:3000/",
      "http://127.0.0.1:3000/",
      "http://100.100.100.200/",
      "http://168.63.129.16/",
      "http://169.254.169.254/",
      "http://224.0.0.1/",
      "http://[fd7a:115c:a1e0::1]/",
    ]) {
      expect(() => readPublicUrl(value, true)).toThrow();
    }
  });
});

describe("isBlockedIpAddress", () => {
  it("blocks loopback, link-local, metadata, and other reserved IPv4 addresses", () => {
    for (const address of [
      "127.0.0.1",
      "169.254.169.254",
      "0.0.0.0",
      "100.100.100.200",
      "168.63.129.16",
      "224.0.0.1",
      "255.255.255.255",
    ]) {
      expect(isBlockedIpAddress(address)).toBe(true);
      expect(isBlockedIpAddress(address, true)).toBe(true);
    }
  });

  it("blocks private IPv4 addresses unless private networks are allowed", () => {
    for (const address of ["10.0.0.5", "172.16.0.2", "192.168.1.1", "100.64.0.1"]) {
      expect(isBlockedIpAddress(address)).toBe(true);
      expect(isBlockedIpAddress(address, true)).toBe(false);
    }
  });

  it("keeps VPN-mapped IPv4 blocked when only private networks are allowed", () => {
    expect(isBlockedIpAddress("198.18.0.196")).toBe(true);
    expect(isBlockedIpAddress("198.18.0.196", true)).toBe(true);
  });

  it("allows public IPv4 addresses", () => {
    for (const address of ["1.1.1.1", "8.8.8.8", "93.184.216.34", "168.63.129.15", "168.63.129.17"]) {
      expect(isBlockedIpAddress(address)).toBe(false);
    }
  });

  it("blocks reserved IPv6 addresses regardless of the private-network flag", () => {
    for (const address of [
      "::",
      "::1",
      "fe80::1",
      "ff02::1",
      "2001:db8::1",
      "100::1",
      "fd00:ec2::254",
      "fd20:ce::254",
      "fd00:c1::a9fe:a9fe",
    ]) {
      expect(isBlockedIpAddress(address)).toBe(true);
      expect(isBlockedIpAddress(address, true)).toBe(true);
    }
  });

  it("blocks unique-local and site-local IPv6 unless private networks are allowed", () => {
    for (const address of [
      "fd00::1",
      "fc00::1",
      "fec0::1",
      "fd7a:115c:a1e0::1",
      "fd20:ce::253",
      "fd00:c1::a9fe:a9fd",
    ]) {
      expect(isBlockedIpAddress(address)).toBe(true);
      expect(isBlockedIpAddress(address, true)).toBe(false);
    }
  });

  it("blocks IANA special-purpose non-global IPv6 ranges regardless of the private-network flag", () => {
    for (const address of [
      "100::1", // discard-only (RFC 6666)
      "100:0:0:1::1", // discard-only extension
      "64:ff9b:1::1", // local-use IPv4/IPv6 translation (RFC 8215)
      "2001:2::1", // benchmarking (RFC 5180)
      "3fff::1", // documentation (RFC 9637)
      "5f00::1", // SRv6 SIDs (RFC 9602)
    ]) {
      expect(isBlockedIpAddress(address)).toBe(true);
      expect(isBlockedIpAddress(address, true)).toBe(true);
    }
  });

  it("applies the IPv4 policy to v4-mapped, NAT64, and 6to4 IPv6 addresses", () => {
    expect(isBlockedIpAddress("::ffff:169.254.169.254")).toBe(true);
    expect(isBlockedIpAddress("::ffff:169.254.169.254", true)).toBe(true);
    expect(isBlockedIpAddress("::ffff:10.0.0.5")).toBe(true);
    expect(isBlockedIpAddress("::ffff:10.0.0.5", true)).toBe(false);
    expect(isBlockedIpAddress("::ffff:8.8.8.8")).toBe(false);
    // NAT64 well-known prefix embedding 127.0.0.1 (7f00:1).
    expect(isBlockedIpAddress("64:ff9b::7f00:1")).toBe(true);
    // 6to4 embedding 192.168.1.1 (c0a8:0101).
    expect(isBlockedIpAddress("2002:c0a8:101::1")).toBe(true);
    expect(isBlockedIpAddress("2002:c0a8:101::1", true)).toBe(false);
    // 168.63.129.16 (a83f:8110) stays blocked in every embedding, even with private networks allowed:
    // v4-mapped, NAT64, 6to4, Teredo server, and Teredo obfuscated client (57c0:7eef).
    for (const address of [
      "::ffff:168.63.129.16",
      "64:ff9b::a83f:8110",
      "2002:a83f:8110::1",
      "2001:0:a83f:8110:0:0:f7f7:f7f7",
      "2001:0:808:808:0:0:57c0:7eef",
    ]) {
      expect(isBlockedIpAddress(address, true)).toBe(true);
    }
  });

  it("applies the IPv4 policy to Teredo client and server addresses", () => {
    expect(isBlockedIpAddress("2001:0:808:808:0:0:5601:5601")).toBe(true);
    expect(isBlockedIpAddress("2001:0:808:808:0:0:5601:5601", true)).toBe(true);
    expect(isBlockedIpAddress("2001:0:808:808:0:0:80ff:fffe")).toBe(true);
    expect(isBlockedIpAddress("2001:0:808:808:0:0:80ff:fffe", true)).toBe(true);
    expect(isBlockedIpAddress("2001:0:808:808:0:0:f5ff:fffa")).toBe(true);
    expect(isBlockedIpAddress("2001:0:808:808:0:0:f5ff:fffa", true)).toBe(false);
    expect(isBlockedIpAddress("2001:0:808:808:0:0:f7f7:f7f7")).toBe(false);
  });

  it("allows public IPv6 addresses and ignores zone suffixes", () => {
    expect(isBlockedIpAddress("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedIpAddress("fe80::1%en0")).toBe(true);
  });

  it("treats unparseable addresses as blocked", () => {
    for (const address of ["", "not-an-ip", "10.0.0", "1.2.3.4.5", ":::1", "fe80::1::2"]) {
      expect(isBlockedIpAddress(address)).toBe(true);
    }
  });
});

describe("isIpv4Address", () => {
  it("accepts canonical dotted-decimal IPv4 literals", () => {
    for (const value of ["127.0.0.1", "10.0.0.5", "169.254.169.254", "0.0.0.0", "255.255.255.255"]) {
      expect(isIpv4Address(value)).toBe(true);
    }
  });

  it("rejects looser numeric forms that a resolver could still treat as an address", () => {
    // Out-of-range or non-4-group numeric hosts must not be mistaken for a
    // validated literal — they have to go through DNS resolved-address checks.
    for (const value of ["0251.0376.0251.0376", "1.2.3.999", "300.1.1.1", "2130706433", "10.0.0", "1.2.3.4.5", ""]) {
      expect(isIpv4Address(value)).toBe(false);
    }
  });

  it("rejects hostnames and IPv6 literals", () => {
    for (const value of ["example.com", "metadata.attacker.com", "::1", "fe80::1"]) {
      expect(isIpv4Address(value)).toBe(false);
    }
  });
});

describe("isIpAddress", () => {
  it("accepts IPv4 and IPv6 literals", () => {
    for (const value of ["127.0.0.1", "8.219.95.213", "::1", "fe80::1", "2606:b740:49::115", "::ffff:10.0.0.1"]) {
      expect(isIpAddress(value)).toBe(true);
    }
  });

  it("rejects the CNAME hostnames workerd reports in a lookup entry's address field", () => {
    // workerd's node:dns maps every DoH answer record into an entry without
    // filtering by type, so CNAME targets arrive where an address is expected.
    for (const value of [
      "controlplane.tailscale.com.",
      "alb-2ez87aepnoql6znr3g.ap-southeast-1.alb.aliyuncsslbintl.com.",
      "ags.privatelink.msidentity.com.",
      "example.com",
      "",
    ]) {
      expect(isIpAddress(value)).toBe(false);
    }
  });
});

describe("classifyIpAddress", () => {
  it("classifies local, metadata, and unsafe special-use targets as always blocked", () => {
    for (const value of [
      "127.0.0.1",
      "169.254.169.254",
      "100.100.100.200",
      "168.63.129.16",
      "::1",
      "fe80::1",
      "ff02::1",
      "fd00:ec2::254",
      "fd20:ce::254",
      "fd00:c1::a9fe:a9fe",
    ]) {
      expect(classifyIpAddress(value)).toBe("always-blocked");
    }
  });

  it("classifies private, VPN-mapped, and public targets", () => {
    for (const value of ["10.0.0.5", "100.64.0.1", "fd00::1"]) {
      expect(classifyIpAddress(value)).toBe("private");
    }
    expect(classifyIpAddress("198.18.0.196")).toBe("vpn-mapped");
    expect(classifyIpAddress("93.184.216.34")).toBe("public");
  });

  it("inherits the class of IPv4 addresses embedded in IPv6", () => {
    expect(classifyIpAddress("::ffff:169.254.169.254")).toBe("always-blocked");
    expect(classifyIpAddress("::ffff:198.18.0.196")).toBe("vpn-mapped");
    expect(classifyIpAddress("::ffff:10.0.0.5")).toBe("private");
    expect(classifyIpAddress("::ffff:8.8.8.8")).toBe("public");
  });

  it("classifies Teredo by the stricter of server and obfuscated client IPv4", () => {
    expect(classifyIpAddress("2001:0:808:808:0:0:5601:5601")).toBe("always-blocked");
    expect(classifyIpAddress("2001:0:808:808:0:0:80ff:fffe")).toBe("always-blocked");
    expect(classifyIpAddress("2001:0:808:808:0:0:39ed:ff3b")).toBe("vpn-mapped");
    expect(classifyIpAddress("2001:0:808:808:0:0:f5ff:fffa")).toBe("private");
    expect(classifyIpAddress("2001:0:808:808:0:0:f7f7:f7f7")).toBe("public");
  });
});

describe("private network access deployment flag", () => {
  it("is disabled by default", () => {
    expect(isPrivateNetworkAccessAllowed()).toBe(false);
  });

  it("reflects the configured value", () => {
    return withProviderNetworkPolicy({ allowPrivateNetwork: true }, async () => {
      expect(isPrivateNetworkAccessAllowed()).toBe(true);

      withProviderNetworkPolicy({}, () => expect(isPrivateNetworkAccessAllowed()).toBe(false));
    });
  });

  it("parses only explicit truthy env values", () => {
    for (const value of ["1", "true", "TRUE", "yes", "on", " True "]) {
      expect(parsePrivateNetworkAccessFlag(value)).toBe(true);
    }
    for (const value of [undefined, "", "0", "false", "no", "off", "disabled"]) {
      expect(parsePrivateNetworkAccessFlag(value)).toBe(false);
    }
  });
});

function readPublicUrl(value: string, allowPrivateNetwork = false): URL {
  return assertPublicHttpUrl(value, {
    fieldName: "url",
    createError: (message) => new Error(message),
    allowPrivateNetwork,
  });
}

describe("trusted egress hosts", () => {
  it("parses a comma-separated list and drops entries that would match nothing", () => {
    expect(parseEgressTrustedHosts(" .feishu.cn , API.Example.com ,, . ,")).toEqual([".feishu.cn", "api.example.com"]);
    expect(parseEgressTrustedHosts(undefined)).toEqual([]);
    expect(parseEgressTrustedHosts("")).toEqual([]);
  });

  it("matches a dot-prefixed entry against the domain and its subdomains only", () => {
    return withProviderNetworkPolicy({ trustedHosts: [".feishu.cn"] }, async () => {
      expect(isEgressTrustedHost("feishu.cn")).toBe(true);
      expect(isEgressTrustedHost("open.feishu.cn")).toBe(true);
      expect(isEgressTrustedHost("OPEN.FEISHU.CN")).toBe(true);
      expect(isEgressTrustedHost("open.feishu.cn.")).toBe(true);
      // A look-alike registration must not inherit the allowlist.
      expect(isEgressTrustedHost("evilfeishu.cn")).toBe(false);
      expect(isEgressTrustedHost("feishu.cn.attacker.example")).toBe(false);
    });
  });

  it("requires an exact match for an entry without a leading dot", () => {
    return withProviderNetworkPolicy({ trustedHosts: ["api.example.com"] }, async () => {
      expect(isEgressTrustedHost("api.example.com")).toBe(true);
      expect(isEgressTrustedHost("sub.api.example.com")).toBe(false);
      expect(isEgressTrustedHost("example.com")).toBe(false);
    });
  });

  it("trusts no hosts by default", () => {
    expect(isEgressTrustedHost("open.feishu.cn")).toBe(false);
    expect(isEgressTrustedHost("")).toBe(false);
  });
});

describe("storeResponseInTransit", () => {
  type Stored = { via: "stream" | "file"; bytes: Uint8Array; name: string; mimeType: string };

  function store(options: { maxBytes: number; streaming: boolean; tooLargeAt?: number }) {
    const stored: Stored[] = [];
    const upload = (bytes: number) => ({ fileId: "f", downloadUrl: "http://t/f", sizeBytes: bytes }) as never;
    const writer = {
      maxBytes: options.maxBytes,
      async create(file: File) {
        stored.push({
          via: "file",
          bytes: new Uint8Array(await file.arrayBuffer()),
          name: file.name,
          mimeType: file.type,
        });
        return upload(file.size);
      },
      createFromStream: options.streaming
        ? async (file: { body: ReadableStream<Uint8Array>; name: string; mimeType: string }) => {
            const chunks: number[] = [];
            for await (const chunk of file.body as unknown as AsyncIterable<Uint8Array>) {
              chunks.push(...chunk);
              if (options.tooLargeAt !== undefined && chunks.length > options.tooLargeAt) {
                throw Object.assign(new Error("Transit file too large"), { code: "file_too_large" });
              }
            }
            stored.push({ via: "stream", bytes: Uint8Array.from(chunks), name: file.name, mimeType: file.mimeType });
            return upload(chunks.length);
          }
        : undefined,
      read: async () => {
        throw new Error("unused");
      },
      delete: async () => false,
    };
    return { stored, writer };
  }

  const options = {
    name: "report.pdf",
    mimeType: "application/pdf",
    fieldName: "Test download",
    createError: (message: string) => Object.assign(new Error(message), { status: 413 }),
  };

  it.each([true, false])(
    "enforces the smaller provider limit without Content-Length (streaming=%s)",
    async (streaming) => {
      const { stored, writer } = store({ maxBytes: 1024, streaming });
      await expect(
        storeResponseInTransit(new Response("12345"), writer, { ...options, maxBytes: 4 }),
      ).rejects.toMatchObject({ status: 413, message: "Test download exceeds 4 bytes" });
      expect(stored).toEqual([]);
    },
  );

  it("pipes the body to a streaming backend instead of buffering it", async () => {
    const { stored, writer } = store({ maxBytes: 1024, streaming: true });
    const upload = await storeResponseInTransit(new Response(new Uint8Array([1, 2, 3])), writer, options);
    expect(stored).toEqual([
      { via: "stream", bytes: new Uint8Array([1, 2, 3]), name: "report.pdf", mimeType: "application/pdf" },
    ]);
    expect(upload.sizeBytes).toBe(3);
  });

  it("keeps the bounded buffered path for backends without streaming", async () => {
    const { stored, writer } = store({ maxBytes: 1024, streaming: false });
    await storeResponseInTransit(new Response(new Uint8Array([4, 5])), writer, options);
    expect(stored.map((s) => [s.via, [...s.bytes]])).toEqual([["file", [4, 5]]]);
  });

  it.each([true, false])("normalizes the mime type the way File does (streaming=%s)", async (streaming) => {
    const { stored, writer } = store({ maxBytes: 1024, streaming });
    await storeResponseInTransit(new Response("content"), writer, {
      ...options,
      mimeType: "Application/X-NDJSON",
    });
    expect(stored[0]?.mimeType).toBe("application/x-ndjson");
  });

  it.each([true, false])(
    "empties a mime type carrying non-ASCII bytes like File does (streaming=%s)",
    async (streaming) => {
      const { stored, writer } = store({ maxBytes: 1024, streaming });
      await storeResponseInTransit(new Response("content"), writer, {
        ...options,
        mimeType: "text/plain\u0080",
      });
      expect(stored[0]?.mimeType).toBe("");
    },
  );

  it.each([true, false])(
    "repairs unpaired filename surrogates without changing emoji (streaming=%s)",
    async (streaming) => {
      const { stored, writer } = store({ maxBytes: 1024, streaming });
      await storeResponseInTransit(new Response("content"), writer, {
        ...options,
        name: "report-\ud800-\udc00-\u{1f4ca}.pdf",
      });
      expect(stored[0]?.name).toBe("report-\ufffd-\ufffd-\u{1f4ca}.pdf");
    },
  );

  it("refuses a declared length over the limit before reading the body", async () => {
    const { stored, writer } = store({ maxBytes: 2, streaming: true });
    const response = new Response(new Uint8Array([1, 2, 3]), { headers: { "content-length": "3" } });
    await expect(storeResponseInTransit(response, writer, options)).rejects.toMatchObject({
      message: "Test download exceeds 2 bytes",
      status: 413,
    });
    expect(stored).toEqual([]);
  });

  it("reports the store's own over-limit refusal as the caller's error", async () => {
    const { writer } = store({ maxBytes: 2, streaming: true, tooLargeAt: 2 });
    await expect(
      storeResponseInTransit(new Response(new Uint8Array([1, 2, 3])), writer, options),
    ).rejects.toMatchObject({ message: "Test download exceeds 2 bytes", status: 413 });
  });
});

describe("hasPathTraversalSegment", () => {
  it("rejects literal and percent-encoded dot segments", () => {
    for (const path of ["/api/../v3", "/api/%2e%2e/v3", "/api/%2E%2e/v3", "/api/%2e./v3", "/api/./v1", "/api/%2e/v1"]) {
      expect(hasPathTraversalSegment(path), path).toBe(true);
    }
  });

  it("rejects dot segments hidden behind an encoded separator inside one segment", () => {
    for (const path of [
      "/api/..%2F..%2F..%2Fv3/users",
      "/api/..%2f..%2fv3",
      "/api/%2e%2e%2Fv3",
      "/api/..%5C..%5Cv3",
      "/api/v1%2F..%2F..%2Fv3",
      "/api/%2e.%2Fv3",
    ]) {
      expect(hasPathTraversalSegment(path), path).toBe(true);
    }
  });

  it("rejects malformed percent encoding", () => {
    for (const path of ["/api/%zz/v1", "/api/v1%", "/api/%E0%A4%A"]) {
      expect(hasPathTraversalSegment(path), path).toBe(true);
    }
  });

  it("accepts encoded separators and dots that do not form a dot segment", () => {
    for (const path of [
      "/projects/group%2Fproject/repository/files/docs%2FREADME%2Emd",
      "/10.1038%2Fnature12373",
      "/@scope%2Fpackage",
      "/files/a%2F%2Fb",
      "/api/v1/...",
      "/api/..hidden/x",
      "/api/v1/items?path=../x#../y",
    ]) {
      expect(hasPathTraversalSegment(path), path).toBe(false);
    }
  });
});
