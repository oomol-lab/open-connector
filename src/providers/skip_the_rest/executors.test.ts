import { beforeEach, describe, expect, it } from "vitest";
import { setupProviderFetchTest, stubFetch } from "../provider-test-fetch.ts";
import { executors } from "./executors.ts";

const context = { getCredential: async () => undefined };

beforeEach(setupProviderFetchTest);

describe("Skip The Rest", () => {
  it("sends lists as repeated parameters and each amount as its own", async () => {
    const calls = stubFetch(() => Response.json({ says: "6 fit" }));

    await expect(
      executors["skip_the_rest.find_tools"]!(
        { kind: "hours", people: 6, amounts: { projects: 3 }, must: ["offline", "works-with:Xero"], under: 0 },
        context,
      ),
    ).resolves.toMatchObject({ ok: true, output: { says: "6 fit" } });
    expect(calls.map((request) => request.url)).toEqual([
      "https://skiptherest.com/api/find?kind=hours&people=6&must=offline&must=works-with%3AXero&under=0&projects=3",
    ]);
  });

  it("does not let an amount replace another parameter", async () => {
    const calls = stubFetch(() => Response.json({}));

    await expect(
      executors["skip_the_rest.get_cost"]!({ tool: "toggl", amounts: { people: 3 } }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(calls).toHaveLength(0);
  });

  it("passes on what the API says is wrong with the question", async () => {
    stubFetch(() => Response.json({ error: "We don't have “nope”." }, { status: 404 }));

    await expect(executors["skip_the_rest.get_tool"]!({ tool: "nope" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "We don't have “nope”." },
    });
  });
});
