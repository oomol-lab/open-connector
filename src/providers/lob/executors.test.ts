import { describe, expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { lobActions } from "./actions.ts";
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
  it.each([
    { name: "bulk_verify_us_addresses", address: { primary_line: "123 Test St", zip_code: "94107" } },
    {
      name: "bulk_verify_international_addresses",
      address: { primary_line: "123 Test St", city: "Toronto", country: "CA" },
    },
  ])("applies the 20-address limit to $name", ({ name, address }) => {
    const action = lobActions.find((action) => action.name === name)!;
    expect(validateActionInput(action, { addresses: Array(20).fill(address) }).valid).toBe(true);
    expect(validateActionInput(action, { addresses: Array(21).fill(address) }).valid).toBe(false);
  });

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
