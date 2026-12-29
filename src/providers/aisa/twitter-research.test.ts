import { expect, test } from "vitest";
import { executeAisaAction } from "./runtime.ts";

test("looks up a numeric X handle by name and preserves extra fields", async () => {
  const payload = { data: { extra: true } };
  const result = await executeAisaAction(
    "get_twitter_profile",
    { handle: "123", by: "handle" },
    {
      apiKey: "test-key",
      fetcher: async (url, init) => {
        expect(String(url)).toBe("https://api.aisa.one/apis/v1/twitter/profiles/123?by=handle");
        expect(init?.method).toBe("GET");
        return Response.json(payload);
      },
    },
  );
  expect(result).toEqual(payload);
});
