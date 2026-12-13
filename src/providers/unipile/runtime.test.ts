import { describe, expect, it } from "vitest";
import { buildUnipileBaseUrl } from "./runtime.ts";

describe("buildUnipileBaseUrl", () => {
  it("reads the host from a bare DSN or a lowercase URL", () => {
    expect(buildUnipileBaseUrl("api1.unipile.com:13111")).toBe("https://api1.unipile.com:13111");
    expect(buildUnipileBaseUrl("https://api1.unipile.com:13111/api/v1")).toBe("https://api1.unipile.com:13111");
  });

  it("strips an upper or mixed-case scheme", () => {
    expect(buildUnipileBaseUrl("HTTPS://api1.unipile.com:13111")).toBe("https://api1.unipile.com:13111");
    expect(buildUnipileBaseUrl("Http://API1.Unipile.com:13111/")).toBe("https://api1.unipile.com:13111");
  });

  it("keeps a zero-padded port that is still in range", () => {
    expect(buildUnipileBaseUrl("api1.unipile.com:013111")).toBe("https://api1.unipile.com:013111");
  });

  it("rejects a value that leaves no host name and port", () => {
    for (const dsn of [
      "ftp://api1.unipile.com:13111",
      "https:/api1.unipile.com",
      "api1.unipile.com:13111?next=1",
      "api1.unipile.com:port",
      "api1.unipile.com:0",
      "api1.unipile.com:99999",
    ]) {
      expect(() => buildUnipileBaseUrl(dsn), dsn).toThrow("dsn must be a valid Unipile host");
    }
  });

  it("rejects an empty DSN", () => {
    expect(() => buildUnipileBaseUrl("   ")).toThrow();
  });
});
