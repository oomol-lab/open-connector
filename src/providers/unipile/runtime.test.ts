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

  it("strips the scheme only at the start", () => {
    expect(() => buildUnipileBaseUrl("api1.unipile.com:13111?next=https://evil.example")).toThrow(
      "dsn must be a valid Unipile host",
    );
  });

  it("rejects an empty DSN", () => {
    expect(() => buildUnipileBaseUrl("   ")).toThrow();
  });
});
