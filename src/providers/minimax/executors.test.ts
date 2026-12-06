import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "minimax-test-key",
  values: { apiKey: "minimax-test-key" },
  profile: { accountId: "minimax:test", displayName: "MiniMax test", grantedScopes: [] },
  metadata: {},
};

afterEach(() => {
  vi.unstubAllGlobals();
});

async function executeCreateVideoV2(input: Record<string, unknown>) {
  const context: ExecutionContext = {
    getCredential: async (service) => {
      expect(service).toBe("minimax");
      return credential;
    },
  };
  return executors["minimax.create_video_generation_v2"]!(input, context);
}

function stubCreateFetch() {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const text = typeof init?.body === "string" ? init.body : await new Request(_input, init).text();
    bodies.push(JSON.parse(text) as Record<string, unknown>);
    return Response.json({
      task_id: "task-mm-1",
      base_resp: { status_code: 0, status_msg: "success" },
    });
  });
  return bodies;
}

describe("MiniMax create_video_generation_v2 validation", () => {
  it("rejects omitted ratio and adaptive on text-only requests", async () => {
    const omitted = await executeCreateVideoV2({
      model: "MiniMax-H3",
      content: [{ type: "text", text: "A calm ocean wave" }],
    });
    expect(omitted).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });

    const adaptive = await executeCreateVideoV2({
      model: "MiniMax-H3",
      ratio: "adaptive",
      content: [{ type: "text", text: "A calm ocean wave" }],
    });
    expect(adaptive).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });
  });

  it("rejects mixed frame and reference media and more than 9 reference images", async () => {
    const mixed = await executeCreateVideoV2({
      model: "MiniMax-H3",
      ratio: "16:9",
      content: [
        { type: "text", text: "Animate" },
        { type: "image_url", role: "first_frame", image_url: { url: "https://example.com/first.png" } },
        { type: "image_url", role: "reference_image", image_url: { url: "https://example.com/ref.png" } },
      ],
    });
    expect(mixed).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });

    const tooManyRefs = await executeCreateVideoV2({
      model: "MiniMax-H3",
      ratio: "16:9",
      content: [
        { type: "text", text: "Too many refs" },
        ...Array.from({ length: 10 }, (_, i) => ({
          type: "image_url",
          role: "reference_image",
          image_url: { url: `https://example.com/ref-${i}.png` },
        })),
      ],
    });
    expect(tooManyRefs).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });
  });

  it("forwards valid text-only 16:9 and reference adaptive requests", async () => {
    const bodies = stubCreateFetch();

    const t2vResult = await executeCreateVideoV2({
      model: "MiniMax-H3",
      ratio: "16:9",
      content: [{ type: "text", text: "A calm ocean wave" }],
    });
    expect(t2vResult).toMatchObject({ ok: true });

    const refResult = await executeCreateVideoV2({
      model: "MiniMax-H3",
      ratio: "adaptive",
      content: [
        { type: "text", text: "Keep character consistent" },
        { type: "image_url", role: "reference_image", image_url: { url: "https://example.com/ref.png" } },
      ],
    });
    expect(refResult).toMatchObject({ ok: true });
    expect(bodies).toHaveLength(2);
  });
});
