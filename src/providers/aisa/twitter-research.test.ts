import { expect, test } from "vitest";
import { executeAisaAction } from "./runtime.ts";

test.each([
  ["get_twitter_profile", { handle: "123", by: "handle" }, "profiles/123?by=handle"],
  ["get_twitter_posts", { urls: ["12", "34"] }, "tweets/batch?url=12&url=34"],
  ["list_twitter_profile_posts", { handle: "NASA", includePinned: false }, "profiles/NASA/tweets?includePinned=false"],
] as const)("sends the current X request and preserves extra fields for %s", async (action, input, suffix) => {
  const payload = { data: { extra: true } };
  const result = await executeAisaAction(action, input, {
    apiKey: "test-key",
    fetcher: async (url, init) => {
      expect(String(url)).toBe("https://api.aisa.one/apis/v1/twitter/" + suffix);
      expect(init?.method).toBe("GET");
      return Response.json(payload);
    },
  });
  expect(result).toEqual(payload);
});
