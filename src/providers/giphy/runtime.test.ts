import { describe, expect, it, vi } from "vitest";
import { giphyActionHandlers, validateGiphyCredential } from "./runtime.ts";

describe("giphy runtime error handling", () => {
  it("preserves non-JSON error bodies", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>502 Bad Gateway</html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
    );

    await expect(giphyActionHandlers.list_trending_gifs({}, { apiKey: "test-key", fetcher })).rejects.toMatchObject({
      status: 502,
      message: "<html>502 Bad Gateway</html>",
    });
  });

  it("extracts the message and response id from JSON error bodies", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ meta: { msg: "Unauthorized", response_id: "abc123" } }, { status: 401 }));

    await expect(validateGiphyCredential({ apiKey: "bad-key" }, fetcher)).rejects.toMatchObject({
      status: 400,
      message: "Unauthorized",
      details: "abc123",
    });
  });

  it.each(["", "x".repeat(65_537)])(
    "falls back to the status for empty or oversized bodies (case %#)",
    async (body) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 503 }));

      await expect(giphyActionHandlers.list_trending_gifs({}, { apiKey: "test-key", fetcher })).rejects.toMatchObject({
        status: 503,
        message: "giphy request failed with 503",
      });
    },
  );
});
