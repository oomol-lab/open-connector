import { describe, expect, it } from "vitest";
import { credentialValidators, foursquareActionHandlers } from "./executors.ts";

function context(respond: () => Response, seen: Array<{ url: string; init?: RequestInit }> = []) {
  return {
    apiKey: "fsq-service-key",
    fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: url.toString(), init });
      return respond();
    }) as typeof fetch,
  };
}

describe("Foursquare authentication", () => {
  it("sends the service key as a Bearer token when searching places", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const result = await foursquareActionHandlers.search_places(
      { query: "coffee", near: "New York, NY", limit: 1 },
      context(() => Response.json({ results: [{ fsq_id: "abc123", name: "Cafe" }] }), seen),
    );

    expect(seen[0]?.url).toContain("/v3/places/search");
    expect(new Headers(seen[0]?.init?.headers).get("authorization")).toBe("Bearer fsq-service-key");
    expect(result).toMatchObject({ results: [{ fsqId: "abc123", name: "Cafe" }] });
  });

  it("validates the service key with the same Bearer token", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    await credentialValidators.apiKey!(
      { apiKey: "fsq-service-key", values: {} },
      context(() => Response.json({ results: [] }), seen),
    );

    expect(new Headers(seen[0]?.init?.headers).get("authorization")).toBe("Bearer fsq-service-key");
  });
});
