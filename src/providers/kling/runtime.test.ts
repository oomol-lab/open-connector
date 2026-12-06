import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { klingActions } from "./actions.ts";
import { collectKlingSubmitInputIssues } from "./contract.ts";
import { executors } from "./executors.ts";

const submitAction = klingActions.find((item) => item.name === "submit_video_generation")!;

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "kling-test-key",
  values: { apiKey: "kling-test-key" },
  profile: { accountId: "kling:test", displayName: "Kling test", grantedScopes: [] },
  metadata: {},
};

afterEach(() => {
  vi.unstubAllGlobals();
});

async function executeSubmit(input: Record<string, unknown>) {
  const context: ExecutionContext = {
    getCredential: async (service) => {
      expect(service).toBe("kling");
      return credential;
    },
  };
  return executors["kling.submit_video_generation"]!(input, context);
}

function stubSubmitFetch() {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const text = typeof init?.body === "string" ? init.body : await new Request(_input, init).text();
    bodies.push(JSON.parse(text) as Record<string, unknown>);
    return Response.json({
      code: 0,
      message: "SUCCEED",
      request_id: "req-1",
      data: {
        id: "task-1",
        status: "submitted",
      },
    });
  });
  return bodies;
}

describe("Kling 3 adaptive aspect ratio", () => {
  it("accepts adaptive with first_frame and omits aspect_ratio upstream", async () => {
    const bodies = stubSubmitFetch();
    const input = {
      model: "kling-3.0",
      prompt: "Animate the first frame gently",
      aspectRatio: "adaptive",
      media: [{ role: "first_frame", url: "https://example.com/first.png" }],
    };

    expect(validateActionInput(submitAction, input).valid).toBe(true);
    const result = await executeSubmit(input);

    expect(result).toMatchObject({ ok: true });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.settings).not.toHaveProperty("aspect_ratio");
  });

  it("accepts adaptive with source_video on kling-3.0-omni and omits aspect_ratio upstream", async () => {
    const bodies = stubSubmitFetch();
    const input = {
      model: "kling-3.0-omni",
      prompt: "Restyle the source video",
      aspectRatio: "adaptive",
      audioMode: "original",
      media: [{ role: "source_video", url: "https://example.com/source.mp4" }],
    };

    expect(validateActionInput(submitAction, input).valid).toBe(true);
    const result = await executeSubmit(input);

    expect(result).toMatchObject({ ok: true });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.settings).not.toHaveProperty("aspect_ratio");
  });

  it("rejects adaptive on text-to-video and reference_image-only inputs in both schema and runtime", async () => {
    expect(
      collectKlingSubmitInputIssues({
        model: "kling-3.0",
        prompt: "Text only video",
        aspectRatio: "adaptive",
        media: [],
        resolution: "720p",
        audioMode: "off",
        watermark: false,
      }),
    ).not.toHaveLength(0);

    const t2vInput = {
      model: "kling-3.0",
      prompt: "Text only video",
      aspectRatio: "adaptive",
    };
    expect(validateActionInput(submitAction, t2vInput).valid).toBe(false);
    const t2vResult = await executeSubmit(t2vInput);
    expect(t2vResult).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });

    const refOnlyInput = {
      model: "kling-3.0-omni",
      prompt: "Reference only video",
      aspectRatio: "adaptive",
      media: [{ role: "reference_image", url: "https://example.com/ref.png" }],
    };
    expect(validateActionInput(submitAction, refOnlyInput).valid).toBe(false);
    const refOnlyResult = await executeSubmit(refOnlyInput);
    expect(refOnlyResult).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });
  });
});
