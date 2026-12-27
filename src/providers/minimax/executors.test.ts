import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { minimaxActions } from "./actions.ts";
import { executors } from "./executors.ts";
import { selectMinimaxModels } from "./text-models.ts";

const createVideoV2Action = minimaxActions.find((item) => item.name === "create_video_generation_v2")!;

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

it("ranks the OpenRouter M4 entry while preserving unrelated models and metadata", () => {
  const before = { id: "other/first" };
  const m3 = { id: "minimax/minimax-m3" };
  const m4 = { id: "minimax/minimax-m4", context_length: 1_000_000 };
  const after = { id: "other/last" };
  expect(selectMinimaxModels({ data: [before, m3, after, m4] }, true)).toEqual({
    data: [before, m4, m3, after],
  });
});

describe("MiniMax-M4 text requests", () => {
  const context: ExecutionContext = { getCredential: async () => credential };

  it("sends the selected model and reasoning effort to Responses", async () => {
    const fetcher = vi.fn(async () => Response.json({ id: "response" }));
    vi.stubGlobal("fetch", fetcher);
    await executors["minimax.create_response"]!({ model: "MiniMax-M4", input: "hello" }, context);
    expect(fetcher).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ body: expect.stringContaining('"model":"MiniMax-M4"') }),
    );
    expect(fetcher).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ body: expect.stringContaining('"effort":"max"') }),
    );
  });

  it("rejects disabled reasoning before sending the request", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const response = await executors["minimax.create_response"]!(
      { model: "MiniMax-M4", input: "hello", reasoning: { effort: "none" } },
      context,
    );
    expect(response).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetcher).not.toHaveBeenCalled();
  });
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
  it("rejects omitted ratio and adaptive on text-only requests in both schema and runtime", async () => {
    const omittedInput = {
      model: "MiniMax-H3",
      resolution: "2K",
      duration: 5,
      content: [{ type: "text", text: "A calm ocean wave" }],
    };
    expect(validateActionInput(createVideoV2Action, omittedInput).valid).toBe(false);
    const omitted = await executeCreateVideoV2(omittedInput);
    expect(omitted).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });

    const adaptiveInput = {
      model: "MiniMax-H3",
      resolution: "2K",
      duration: 5,
      ratio: "adaptive",
      content: [{ type: "text", text: "A calm ocean wave" }],
    };
    expect(validateActionInput(createVideoV2Action, adaptiveInput).valid).toBe(false);
    const adaptive = await executeCreateVideoV2(adaptiveInput);
    expect(adaptive).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });
  });

  it("rejects mixed frame and reference media and more than 9 reference images", async () => {
    const mixed = await executeCreateVideoV2({
      model: "MiniMax-H3",
      duration: 5,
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
      duration: 5,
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

  it("accepts and forwards valid text-only 16:9 and media-guided omitted or adaptive requests", async () => {
    const bodies = stubCreateFetch();

    const t2vInput = {
      model: "MiniMax-H3",
      resolution: "2K",
      duration: 5,
      ratio: "16:9",
      content: [{ type: "text", text: "A calm ocean wave" }],
    };
    expect(validateActionInput(createVideoV2Action, t2vInput).valid).toBe(true);
    expect(await executeCreateVideoV2(t2vInput)).toMatchObject({ ok: true });

    const refAdaptiveInput = {
      model: "MiniMax-H3",
      resolution: "2K",
      duration: 5,
      ratio: "adaptive",
      content: [
        { type: "text", text: "Keep character consistent" },
        { type: "image_url", role: "reference_image", image_url: { url: "https://example.com/ref.png" } },
      ],
    };
    expect(validateActionInput(createVideoV2Action, refAdaptiveInput).valid).toBe(true);
    expect(await executeCreateVideoV2(refAdaptiveInput)).toMatchObject({ ok: true });

    const refOmittedInput = {
      model: "MiniMax-H3",
      resolution: "2K",
      duration: 5,
      content: [
        { type: "text", text: "Keep character consistent" },
        { type: "image_url", role: "reference_image", image_url: { url: "https://example.com/ref.png" } },
      ],
    };
    expect(validateActionInput(createVideoV2Action, refOmittedInput).valid).toBe(true);
    expect(await executeCreateVideoV2(refOmittedInput)).toMatchObject({ ok: true });

    expect(bodies).toHaveLength(3);
  });
});

describe("MiniMax account balance errors", () => {
  const context: ExecutionContext = { getCredential: async () => credential };

  // The v1 endpoints answer HTTP 200 and carry the failure in base_resp.
  it.each([
    { statusCode: 1008, message: "insufficient balance", code: "insufficient_credit", status: 402 },
    { statusCode: 2053, message: "insufficient credit", code: "insufficient_credit", status: 402 },
    { statusCode: 1002, message: "rate limit", code: "rate_limited", status: 429 },
  ])("maps base_resp code $statusCode to $code", async ({ statusCode, message, code, status }) => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ task_id: "", base_resp: { status_code: statusCode, status_msg: message } }),
    );

    const result = await executors["minimax.text_to_video"]!(
      { model: "MiniMax-Hailuo-2.3", prompt: "A calm ocean wave" },
      context,
    );

    expect(result).toMatchObject({ ok: false, error: { code, message, details: { status } } });
  });

  it("maps an HTTP 402 from the v2 endpoints to insufficient_credit", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { type: "error", error: { type: "insufficient_balance_error", message: "insufficient balance (1008)" } },
        { status: 402 },
      ),
    );

    const result = await executeCreateVideoV2({
      model: "MiniMax-H3",
      duration: 5,
      ratio: "16:9",
      content: [{ type: "text", text: "A calm ocean wave" }],
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "insufficient_credit", message: "insufficient balance (1008)", details: { status: 402 } },
    });
  });
});
