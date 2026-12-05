import { describe, expect, it } from "vitest";
import { assetfeedActionHandlers, credentialValidators } from "./executors.ts";

const okBody = {
  data: {
    status: "ok",
    ai_fraction: 0.62,
    unsure_fraction: 0.1,
    verdict: "ai",
    words: 120,
    windows: [{ paragraphs: "1-2", words: 120, score: 0.62, verdict: "ai" }],
  },
};

function context(respond: () => Response, seen: Array<{ url: string; init?: RequestInit }> = []) {
  return {
    apiKey: "af-key",
    fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: url.toString(), init });
      return respond();
    }) as typeof fetch,
  };
}

describe("AssetFeed detector", () => {
  it("posts the text with a Bearer key and normalizes the result", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const result = await assetfeedActionHandlers.detect_ai_text(
      { text: "some words" },
      context(() => Response.json(okBody), seen),
    );

    expect(seen[0]?.url).toBe("https://api.assetfeed.com/api/v1/ai-detector/checks");
    expect(new Headers(seen[0]?.init?.headers).get("authorization")).toBe("Bearer af-key");
    expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({ text: "some words" });
    expect(result).toMatchObject({
      aiFraction: 0.62,
      verdict: "ai",
      words: 120,
      segments: [{ paragraphs: "1-2", words: 120, score: 0.62, verdict: "ai" }],
    });
  });

  it("rejects texts the detector cannot score", async () => {
    await expect(
      assetfeedActionHandlers.detect_ai_text(
        { text: "short" },
        context(() => Response.json({ data: { status: "too_short" } })),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("maps credit exhaustion and bad keys", async () => {
    const run = (status: number) =>
      assetfeedActionHandlers.detect_ai_text(
        { text: "x" },
        context(() => Response.json({ message: "no" }, { status })),
      );
    await expect(run(402)).rejects.toMatchObject({ status: 402, code: "insufficient_credit" });
    await expect(run(401)).rejects.toMatchObject({ status: 401 });
  });

  it("turns a rejected key into a field error during validation", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "bad", values: {} },
        context(() => Response.json({ message: "Unauthenticated." }, { status: 401 })),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
