import { describe, expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { tripo3dActions } from "./actions.ts";
import { tripo3dActionHandlers, tripo3dApiBaseUrl, validateTripo3dCredential } from "./runtime.ts";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function asFetch(handler: (input: string | URL | Request, init?: RequestInit) => Promise<Response>): typeof fetch {
  return handler as unknown as typeof fetch;
}

const submitGenerationAction = tripo3dActions.find((item) => item.name === "submit_3d_generation")!;
const submitRemeshAction = tripo3dActions.find((item) => item.name === "submit_remesh")!;

describe("Tripo3D runtime", () => {
  it("routes all 7 endpoints with snake_case payloads and family-prefixed taskIds", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fetcher = asFetch(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(new Headers(init?.headers).get("authorization")).toBe("Key test-key");
      requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return jsonResponse({ request_id: "req-1", status: "IN_QUEUE" });
    });

    const ctx = { apiKey: "test-key", fetcher };

    expect(
      await tripo3dActionHandlers.submit_3d_generation({ prompt: "  A brass lantern  ", faceLimit: 1_500_000 }, ctx),
    ).toEqual({ taskId: "h3.5:req-1" });

    expect(
      await tripo3dActionHandlers.submit_3d_generation(
        { imageUrl: "https://example.com/a.png", textureAlignment: "geometry" },
        ctx,
      ),
    ).toEqual({ taskId: "h3.5:req-1" });

    expect(
      await tripo3dActionHandlers.submit_3d_generation(
        { imageUrls: ["https://example.com/1.png", "https://example.com/2.png"] },
        ctx,
      ),
    ).toEqual({ taskId: "h3.5:req-1" });

    expect(
      await tripo3dActionHandlers.submit_3d_generation(
        {
          model: "p2",
          prompt: "A crate",
          quad: true,
          faceLimit: 12_000,
          textureQuality: "fast",
          textureVersion: "v3.5-20260815",
        },
        ctx,
      ),
    ).toEqual({ taskId: "p2:req-1" });

    expect(
      await tripo3dActionHandlers.submit_3d_generation(
        { model: "p2", imageUrl: "https://example.com/b.png", texture: false, pbr: false },
        ctx,
      ),
    ).toEqual({ taskId: "p2:req-1" });

    expect(
      await tripo3dActionHandlers.submit_remesh(
        { meshUrl: "https://example.com/in.glb", quad: true, faceLimit: 8000, partNames: [" body "] },
        ctx,
      ),
    ).toEqual({ taskId: "tripo:req-1" });

    expect(
      await tripo3dActionHandlers.submit_mesh_segmentation({ meshUrl: "https://example.com/in.glb" }, ctx),
    ).toEqual({ taskId: "tripo:req-1" });

    expect(requests).toEqual([
      { url: `${tripo3dApiBaseUrl}/h3.5/text-to-3d`, body: { prompt: "A brass lantern", face_limit: 1_500_000 } },
      {
        url: `${tripo3dApiBaseUrl}/h3.5/image-to-3d`,
        body: { image_url: "https://example.com/a.png", texture_alignment: "geometry" },
      },
      {
        url: `${tripo3dApiBaseUrl}/h3.5/multiview-to-3d`,
        body: { image_urls: ["https://example.com/1.png", "https://example.com/2.png"] },
      },
      {
        url: `${tripo3dApiBaseUrl}/p2/text-to-3d`,
        body: {
          prompt: "A crate",
          face_limit: 12_000,
          texture_quality: "fast",
          texture_version: "v3.5-20260815",
          quad: true,
        },
      },
      {
        url: `${tripo3dApiBaseUrl}/p2/image-to-3d`,
        body: { image_url: "https://example.com/b.png", texture: false, pbr: false },
      },
      {
        url: `${tripo3dApiBaseUrl}/tripo/remesh`,
        body: { mesh_url: "https://example.com/in.glb", quad: true, face_limit: 8000, part_names: ["body"] },
      },
      { url: `${tripo3dApiBaseUrl}/tripo/segment`, body: { mesh_url: "https://example.com/in.glb" } },
    ]);
  });

  it("enforces schema and runtime cross-field constraints", async () => {
    expect(
      validateActionInput(submitGenerationAction, {
        model: "p2",
        mode: "multiview_to_3d",
        imageUrls: ["https://example.com/1.png", "https://example.com/2.png"],
      }).valid,
    ).toBe(false);

    expect(
      validateActionInput(submitRemeshAction, {
        meshUrl: "https://example.com/in.glb",
        quad: true,
        faceLimit: 10_001,
      }).valid,
    ).toBe(false);

    await expect(
      tripo3dActionHandlers.submit_3d_generation(
        { prompt: "Lantern", geometryQuality: "standard", faceLimit: 2_000_001 },
        { apiKey: "k", fetcher: fetch },
      ),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      tripo3dActionHandlers.get_3d_task({ taskId: "raw-id-without-prefix" }, { apiKey: "k", fetcher: fetch }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("polls family-specific queue URLs, normalizes outputs, and maps authorization_error", async () => {
    const fetcher = asFetch(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${tripo3dApiBaseUrl}/p2/requests/req-ok/status`) {
        return jsonResponse({ status: "COMPLETED" });
      }
      if (url === `${tripo3dApiBaseUrl}/p2/requests/req-ok`) {
        return jsonResponse({
          model_mesh: { url: "https://v3b.fal.media/files/model.glb", file_size: 2048 },
          model_urls: { glb: { url: "https://v3b.fal.media/files/model.glb" } },
          rendered_image: { url: "https://v3b.fal.media/files/preview.png" },
          task_id: "tripo-123",
        });
      }
      if (url === `${tripo3dApiBaseUrl}/tripo/requests/req-fail/status`) {
        return jsonResponse({ status: "COMPLETED", error: "Runner failed", error_type: "runner_error" });
      }
      if (url === `${tripo3dApiBaseUrl}/tripo/requests/req-fail`) {
        return jsonResponse({ detail: "Mesh is empty" }, 422, { "x-fal-billable-units": "0" });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    expect(await tripo3dActionHandlers.get_3d_task({ taskId: "p2:req-ok" }, { apiKey: "k", fetcher })).toEqual({
      taskId: "p2:req-ok",
      state: "succeeded",
      modelMesh: { url: "https://v3b.fal.media/files/model.glb", fileSize: 2048 },
      modelUrls: { glb: { url: "https://v3b.fal.media/files/model.glb" } },
      renderedImage: { url: "https://v3b.fal.media/files/preview.png" },
      tripoTaskId: "tripo-123",
    });

    expect(await tripo3dActionHandlers.get_3d_task({ taskId: "tripo:req-fail" }, { apiKey: "k", fetcher })).toEqual({
      taskId: "tripo:req-fail",
      state: "failed",
      error: { code: "runner_error", message: "Mesh is empty" },
    });

    await expect(
      tripo3dActionHandlers.submit_3d_generation(
        { prompt: "Lantern" },
        {
          apiKey: "bad",
          fetcher: asFetch(async () =>
            jsonResponse({ error: { type: "authorization_error", message: "Invalid API key" } }, 401),
          ),
        },
      ),
    ).rejects.toMatchObject({ status: 401, code: "authorization_failed" });

    await expect(
      validateTripo3dCredential(
        "bad",
        asFetch(async () => jsonResponse({ error: { type: "authorization_error", message: "Invalid API key" } }, 401)),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
