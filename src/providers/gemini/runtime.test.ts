import { describe, expect, it } from "vitest";
import { embedGeminiContent, generateGeminiContent } from "./runtime.ts";

describe("Gemini embed_content", () => {
  // Google shut text-embedding-004 down on 2026-01-14, so a default that names
  // it fails every embed_content call made without a model.
  it("calls a served embedding model when the input names none", async () => {
    const urls: string[] = [];
    const fetcher = async (url: string | URL | Request) => {
      urls.push(String(url));
      return Response.json({ embedding: { values: [0.1, 0.2, 0.3] } });
    };

    const result = await embedGeminiContent({ text: "hello" }, { apiKey: "test-key", fetcher });

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/models/gemini-embedding-001:embedContent");
    expect(result).toMatchObject({ dimensions: 3 });
  });
});

describe("Gemini generate_content", () => {
  // The Gemini API retired gemini-2.5-flash on 2026-12-01 and now reroutes it to
  // a Flash-Lite model, so a default that names it no longer runs on Flash.
  it("calls a served Flash model when the input names none", async () => {
    const urls: string[] = [];
    const fetcher = async (url: string | URL | Request) => {
      urls.push(String(url));
      return Response.json({ candidates: [{ content: { parts: [{ text: "hi" }] } }] });
    };

    const result = await generateGeminiContent({ prompt: "hello" }, { apiKey: "test-key", fetcher });

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/models/gemini-3.6-flash:generateContent");
    expect(result).toMatchObject({ text: "hi" });
  });
});
