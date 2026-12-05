import { describe, expect, it } from "vitest";
import { lobActionHandlers } from "./executors.ts";

function context(respond: () => Response, seen: URL[] = []) {
  return {
    apiKey: "test_key",
    fetcher: async (url: string | URL | Request) => {
      seen.push(new URL(url.toString()));
      return respond();
    },
  };
}

describe("Lob bulk address verification", () => {
  it("posts US addresses to the documented bulk endpoint", async () => {
    const seen: URL[] = [];
    await lobActionHandlers.bulk_verify_us_addresses(
      { addresses: [{ primary_line: "210 King St", city: "San Francisco", state: "CA" }] },
      context(() => Response.json({ addresses: [], errors: false }), seen),
    );

    expect(seen[0]?.toString()).toBe("https://api.lob.com/v1/bulk/us_verifications");
  });

  it("posts international addresses to the documented bulk endpoint", async () => {
    const seen: URL[] = [];
    await lobActionHandlers.bulk_verify_international_addresses(
      { addresses: [{ primary_line: "370 Water St", city: "Summerside", country: "CA" }] },
      context(() => Response.json({ addresses: [], errors: false }), seen),
    );

    expect(seen[0]?.toString()).toBe("https://api.lob.com/v1/bulk/intl_verifications");
  });
});
