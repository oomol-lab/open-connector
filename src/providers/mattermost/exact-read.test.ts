import { expect, it, vi } from "vitest";
import { mattermostActionHandlers } from "./runtime.ts";
it("fetches a post by its ID in one request", async () => {
  const post = { id: "post", channel_id: "channel", message: "Hello" };
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(post));
  await expect(
    mattermostActionHandlers.get_post(
      { postId: "post" },
      { apiKey: "fixture", apiBaseUrl: "https://mattermost.example/api/v4", fetcher },
    ),
  ).resolves.toEqual({ post });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(String(fetcher.mock.calls[0]?.[0])).toBe("https://mattermost.example/api/v4/posts/post");
});
