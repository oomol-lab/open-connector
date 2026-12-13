import { describe, expect, it } from "vitest";
import { normalizeWorkableSubdomain } from "./runtime.ts";

describe("normalizeWorkableSubdomain", () => {
  it("reads the account from a bare subdomain or a workable.com URL", () => {
    expect(normalizeWorkableSubdomain("acme")).toBe("acme");
    expect(normalizeWorkableSubdomain("acme.workable.com")).toBe("acme");
    expect(normalizeWorkableSubdomain("https://acme.workable.com/spi/v3")).toBe("acme");
  });

  it("accepts the scheme and host in any letter case", () => {
    expect(normalizeWorkableSubdomain("HTTPS://acme.workable.com")).toBe("acme");
    expect(normalizeWorkableSubdomain("https://Acme.Workable.com/")).toBe("acme");
    expect(normalizeWorkableSubdomain("ACME.WORKABLE.COM")).toBe("acme");
  });

  it("strips workable.com only from the end of the host", () => {
    expect(() => normalizeWorkableSubdomain("acme.workable.com.evil.example")).toThrow(
      "Workable subdomain must be a single account subdomain",
    );
  });

  it("rejects empty and multi-label values", () => {
    expect(() => normalizeWorkableSubdomain("  ")).toThrow("Workable subdomain is required");
    expect(() => normalizeWorkableSubdomain("acme.example.com")).toThrow(
      "Workable subdomain must be a single account subdomain",
    );
  });
});
