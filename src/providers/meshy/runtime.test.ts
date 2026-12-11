import { expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { toProviderExecutionError } from "../provider-runtime.ts";
import { meshyActions } from "./actions.ts";
import { meshyActionHandlers, readMeshyProxyError, validateMeshyCredential } from "./runtime.ts";

const apiKey = "msy_test";
const submitAction = meshyActions.find((action) => action.name === "submit_3d_generation")!;

function requestOf(fetcher: ReturnType<typeof vi.fn<typeof fetch>>): { url: string; init: RequestInit; body: unknown } {
  const [url, init] = fetcher.mock.calls[0]!;
  return { url: String(url), init: init!, body: init?.body ? JSON.parse(String(init.body)) : undefined };
}

function accepted(id: string): Response {
  return Response.json({ id, type: "text-to-3d", status: "PENDING", progress: 0, output: null }, { status: 202 });
}

it("submits text to 3D in one call and picks a texture model when the task is textured", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => accepted("task-1"));
  const output = await meshyActionHandlers.submit_3d_generation!(
    { prompt: "a wooden chair", aiModel: "meshy-7.5", enablePbr: true },
    { apiKey, fetcher },
  );
  expect(output).toEqual({ taskId: "task-1" });
  const { url, init, body } = requestOf(fetcher);
  expect(url).toBe("https://api.meshy.ai/openapi/v2/text-to-3d");
  expect(init.method).toBe("POST");
  expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
  expect(body).toEqual({ prompt: "a wooden chair", ai_model: "meshy-7.5", texture_model: "meshy-7", enable_pbr: true });
});

it("sends no texture model for a mesh-only task", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => accepted("task-2"));
  await meshyActionHandlers.submit_3d_generation!(
    { imageUrl: "https://example.com/chair.png", shouldTexture: false, targetFormats: ["glb", "stl"] },
    { apiKey, fetcher },
  );
  const { url, body } = requestOf(fetcher);
  expect(url).toBe("https://api.meshy.ai/openapi/v2/image-to-3d");
  expect(body).toEqual({
    image_url: "https://example.com/chair.png",
    should_texture: false,
    target_formats: ["glb", "stl"],
  });
});

it("routes several images to multi-image to 3D", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => accepted("task-3"));
  const imageUrls = ["https://example.com/front.png", "https://example.com/back.png"];
  await meshyActionHandlers.submit_3d_generation!({ imageUrls, textureModel: "meshy-n1" }, { apiKey, fetcher });
  const { url, body } = requestOf(fetcher);
  expect(url).toBe("https://api.meshy.ai/openapi/v2/multi-image-to-3d");
  expect(body).toEqual({ image_urls: imageUrls, texture_model: "meshy-n1" });
});

it("rejects input that does not name exactly one source or contradicts mode", async () => {
  const fetcher = vi.fn<typeof fetch>();
  await expect(
    meshyActionHandlers.submit_3d_generation!(
      { prompt: "a chair", imageUrl: "https://example.com/a.png" },
      { apiKey, fetcher },
    ),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    meshyActionHandlers.submit_3d_generation!({ mode: "image_to_3d", prompt: "a chair" }, { apiKey, fetcher }),
  ).rejects.toMatchObject({ status: 400 });
  expect(fetcher).not.toHaveBeenCalled();
  expect(validateActionInput(submitAction, { prompt: "a chair", imageUrl: "https://example.com/a.png" }).valid).toBe(
    false,
  );
  expect(validateActionInput(submitAction, { mode: "image_to_3d", prompt: "a chair" }).valid).toBe(false);
  expect(
    validateActionInput(submitAction, { imageUrls: ["https://example.com/a.png"], aiModel: "meshy-t2.5" }).valid,
  ).toBe(false);
  expect(
    validateActionInput(submitAction, { prompt: "a chair", texturePrompt: "oak", textureImageUrl: "https://e.com/a" })
      .valid,
  ).toBe(false);
  expect(
    validateActionInput(submitAction, { imageUrls: ["https://example.com/a.png"], textureModel: "meshy-6-lite" }).valid,
  ).toBe(false);
  expect(validateActionInput(submitAction, { prompt: "a chair", textureModel: "meshy-6-lite" }).valid).toBe(true);
  expect(
    validateActionInput(submitAction, {
      imageUrls: ["https://example.com/a.png"],
      shouldTexture: false,
      textureModel: "meshy-6-lite",
    }).valid,
  ).toBe(true);
  expect(validateActionInput(submitAction, { prompt: "a chair", aiModel: "meshy-t2.5" }).valid).toBe(true);
});

it("reads a succeeded task from the Tasks route", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      id: "task-1",
      type: "text-to-3d",
      status: "SUCCEEDED",
      progress: 100,
      expires_at: null,
      consumed_credits: 30,
      task_error: null,
      output: {
        model_urls: { glb: "https://assets.meshy.ai/model.glb", fbx: "https://assets.meshy.ai/model.fbx" },
        thumbnail_url: "https://assets.meshy.ai/preview.png",
        texture_urls: [],
      },
    }),
  );
  const output = await meshyActionHandlers.get_3d_task!({ taskId: "task/1" }, { apiKey, fetcher });
  expect(requestOf(fetcher).url).toBe("https://api.meshy.ai/openapi/v2/tasks/task%2F1");
  expect(output).toMatchObject({
    taskId: "task-1",
    type: "text-to-3d",
    state: "succeeded",
    status: "SUCCEEDED",
    progress: 100,
    modelUrl: "https://assets.meshy.ai/model.glb",
    thumbnailUrl: "https://assets.meshy.ai/preview.png",
    consumedCredits: 30,
  });
});

it.each([
  ["PENDING", "processing"],
  ["IN_PROGRESS", "processing"],
  ["FAILED", "failed"],
  ["CANCELED", "cancelled"],
])("maps task status %s to %s", async (status, state) => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      id: "task",
      status,
      progress: 0,
      output: null,
      task_error: status === "FAILED" ? { type: "invalid_input", code: "invalid_input", message: "bad image" } : null,
    }),
  );
  const output = await meshyActionHandlers.get_3d_task!({ taskId: "task" }, { apiKey, fetcher });
  expect(output).toMatchObject({ state });
  if (status === "FAILED") {
    expect(output).toMatchObject({ error: { type: "invalid_input", code: "invalid_input", message: "bad image" } });
  }
});

it.each([
  [401, { message: "Invalid API key" }, "authorization_failed"],
  [
    402,
    { type: "payment_required", code: "insufficient_credits", message: "Not enough credits" },
    "insufficient_credit",
  ],
  [403, { type: "invalid_input", code: "moderation_blocked_nsfw", message: "Blocked" }, "invalid_input"],
  [403, { type: "permission_denied", code: "ip_not_authorized", message: "IP" }, "authorization_failed"],
  [404, { type: "not_found", code: "task_not_found", message: "No task" }, "invalid_input"],
  [429, { type: "rate_limited", code: "rate_limit_exceeded", message: "Slow down" }, "rate_limited"],
  [500, { type: "server_error", code: "internal_error", message: "Oops" }, "provider_error"],
])("classifies HTTP %s as %s", async (status, body, expected) => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(body, { status: Number(status) }));
  const error = await meshyActionHandlers.get_3d_task!({ taskId: "task" }, { apiKey, fetcher }).catch((e) => e);
  expect(toProviderExecutionError(error, "failed")).toMatchObject({ error: { code: expected } });
});

it("reports a rejected key as a form error while connecting", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: "Invalid API key" }, { status: 401 }));
  await expect(validateMeshyCredential({ apiKey }, { fetcher })).rejects.toMatchObject({ status: 400 });
  expect(requestOf(fetcher).url).toBe("https://api.meshy.ai/openapi/v2/balance");
});

it("reads the credit balance", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ balance: 1000, monthly_credits: 600, permanent_credits: 400, monthly_resets_at: null }),
  );
  await expect(meshyActionHandlers.get_balance!({}, { apiKey, fetcher })).resolves.toEqual({
    balance: 1000,
    monthlyCredits: 600,
    permanentCredits: 400,
    monthlyResetsAt: null,
  });
});

it("keeps moderation refusals as invalid input in the raw proxy", async () => {
  const response = Response.json(
    { type: "invalid_input", code: "moderation_blocked_nsfw", message: "Blocked" },
    { status: 403 },
  );
  expect(toProviderExecutionError(await readMeshyProxyError(response), "failed")).toMatchObject({
    error: { code: "invalid_input" },
  });
  const denied = Response.json(
    { type: "permission_denied", code: "ip_not_authorized", message: "IP" },
    { status: 403 },
  );
  expect(toProviderExecutionError(await readMeshyProxyError(denied), "failed")).toMatchObject({
    error: { code: "authorization_failed" },
  });
});
