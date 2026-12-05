import { describe, expect, it } from "vitest";
import { assetfeedActionHandlers, credentialValidators } from "./executors.ts";

const okBody = {
  success: true,
  data: {
    status: "ok",
    ai_fraction: 0.62,
    unsure_fraction: 0.1,
    verdict: "AI",
    words: 120,
    windows: [{ paragraphs: [0, 2, 3], words: 120, score: 0.62, verdict: "AI" }],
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
      verdict: "AI",
      words: 120,
      segments: [{ paragraphs: [0, 2, 3], words: 120, score: 0.62, verdict: "AI" }],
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
  it.each([
    [401, undefined],
    [402, "insufficient_credit"],
    [429, undefined],
    [503, undefined],
  ])("preserves HTTP %s for non-JSON errors", async (status, code) => {
    await expect(
      assetfeedActionHandlers.detect_ai_text(
        { text: "x" },
        context(() => new Response("Upstream failure", { status })),
      ),
    ).rejects.toMatchObject({ status: status >= 500 ? 502 : status, code, message: "Upstream failure" });
  });

  it("keeps strict JSON parsing for successful responses", async () => {
    await expect(
      assetfeedActionHandlers.detect_ai_text(
        { text: "x" },
        context(() => new Response("invalid JSON")),
      ),
    ).rejects.toMatchObject({ status: 502, message: "AssetFeed returned invalid JSON" });
  });

  it("preserves nested upstream error messages", async () => {
    await expect(
      assetfeedActionHandlers.detect_ai_text(
        { text: "x" },
        context(() =>
          Response.json({ success: false, error: { message: "Not enough credits for this check." } }, { status: 402 }),
        ),
      ),
    ).rejects.toMatchObject({ status: 402, message: "Not enough credits for this check." });
  });

  it.each([{ ai_fraction: -0.1 }, { unsure_fraction: 1.1 }, { windows: [{ paragraphs: [0], score: 2 }] }])(
    "rejects out-of-range detector scores: %j",
    async (data) => {
      await expect(
        assetfeedActionHandlers.detect_ai_text(
          { text: "x" },
          context(() => Response.json({ ...okBody, data: { ...okBody.data, ...data } })),
        ),
      ).rejects.toMatchObject({ status: 502 });
    },
  );

  it("accepts the unscored short-text result when validating a key", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "valid", values: {} },
        context(() => Response.json({ success: true, data: { status: "too_short" } })),
      ),
    ).resolves.toMatchObject({ profile: { displayName: "AssetFeed API Key" } });
  });

  it("maps a non-JSON authentication failure to a validation field error", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "bad", values: {} },
        context(() => new Response("Unauthenticated.", { status: 401 })),
      ),
    ).rejects.toMatchObject({ status: 400, message: "Unauthenticated." });
  });
});
