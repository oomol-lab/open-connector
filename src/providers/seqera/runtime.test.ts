import { describe, expect, it } from "vitest";
import { normalizeSeqeraApiBaseUrl } from "./runtime.ts";

describe("normalizeSeqeraApiBaseUrl", () => {
  it("falls back to the hosted API when no base URL is given", () => {
    expect(normalizeSeqeraApiBaseUrl(undefined, "apiBaseUrl")).toBe("https://api.cloud.seqera.io");
  });

  it("accepts a bare host and a trailing slash", () => {
    expect(normalizeSeqeraApiBaseUrl("api.tower.nf", "apiBaseUrl")).toBe("https://api.tower.nf");
    expect(normalizeSeqeraApiBaseUrl("https://api.tower.nf/", "apiBaseUrl")).toBe("https://api.tower.nf");
  });

  it("reads a scheme written in upper or mixed case", () => {
    expect(normalizeSeqeraApiBaseUrl("HTTPS://api.tower.nf", "apiBaseUrl")).toBe("https://api.tower.nf");
    expect(normalizeSeqeraApiBaseUrl("HtTpS://api.tower.nf/", "apiBaseUrl")).toBe("https://api.tower.nf");
  });

  it("still rejects plain http away from localhost", () => {
    expect(() => normalizeSeqeraApiBaseUrl("http://api.tower.nf", "apiBaseUrl")).toThrow("must use https");
  });
});
