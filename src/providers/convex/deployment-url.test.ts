import { describe, expect, it } from "vitest";
import { normalizeDeploymentUrl } from "./executors.ts";

describe("normalizeDeploymentUrl", () => {
  it("accepts a deployment name, a bare host, or a full URL for the same deployment", () => {
    for (const value of [
      "happy-otter-123",
      "happy-otter-123.convex.cloud",
      "https://happy-otter-123.convex.cloud",
      "HTTPS://happy-otter-123.convex.cloud/",
      "Happy-Otter-123.Convex.Cloud",
    ]) {
      expect(normalizeDeploymentUrl(value), value).toBe("https://happy-otter-123.convex.cloud");
    }
  });

  it("still rejects other hosts, plain http and credentials", () => {
    expect(() => normalizeDeploymentUrl("example.com.evil")).toThrow("hosted *.convex.cloud deployment");
    expect(() => normalizeDeploymentUrl("a.b.convex.cloud")).toThrow("hosted *.convex.cloud deployment");
    expect(() => normalizeDeploymentUrl("http://happy-otter-123.convex.cloud")).toThrow("must use https");
    expect(() => normalizeDeploymentUrl("https://u:p@happy-otter-123.convex.cloud")).toThrow(
      "must not include credentials",
    );
  });
});
