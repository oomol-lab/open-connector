import { expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { toProviderExecutionError } from "../provider-runtime.ts";
import { meshyActions } from "./actions.ts";
import { meshyActionHandlers, readMeshyError, validateMeshyCredential } from "./runtime.ts";

const apiKey = "msy_test";
const submitAction = meshyActions.find((action) => action.name === "submit_3d_generation")!;

function requestOf(fetcher: ReturnType<typeof vi.fn<typeof fetch>>): { url: string; init: RequestInit; body: unknown } {
  const [url, init] = fetcher.mock.calls[0]!;
  return { url: String(url), init: init!, body: init?.body ? JSON.parse(String(init.body)) : undefined };
}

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

it.each([
  [401, { message: "Invalid API key" }, "provider_error"],
  [
    402,
    { type: "payment_required", code: "insufficient_credits", message: "Not enough credits" },
    "insufficient_credit",
  ],
  [403, { type: "invalid_input", code: "moderation_blocked_nsfw", message: "Blocked" }, "invalid_input"],
  [403, { type: "permission_denied", code: "ip_not_authorized", message: "IP" }, "provider_error"],
  [404, { type: "not_found", code: "task_not_found", message: "No task" }, "invalid_input"],
  [429, { type: "rate_limited", code: "rate_limit_exceeded", message: "Slow down" }, "rate_limited"],
  [500, { type: "server_error", code: "internal_error", message: "Oops" }, "provider_error"],
])("classifies HTTP %s as %s", async (status, body, expected) => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(body, { status: Number(status) }));
  const error = await meshyActionHandlers.get_3d_task!({ taskId: "task" }, { apiKey, fetcher }).catch((e) => e);
  expect(toProviderExecutionError(error, "failed")).toMatchObject({ error: { code: expected } });
});

it("preserves an ambiguous 401 when checking the balance", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: "Invalid API key" }, { status: 401 }));
  await expect(validateMeshyCredential({ apiKey }, { fetcher })).rejects.toMatchObject({
    status: 401,
    code: "provider_error",
  });
  expect(requestOf(fetcher).url).toBe("https://api.meshy.ai/openapi/v2/balance");
});

it("keeps moderation refusals as invalid input in the raw proxy", async () => {
  const response = Response.json(
    { type: "invalid_input", code: "moderation_blocked_nsfw", message: "Blocked" },
    { status: 403 },
  );
  expect(toProviderExecutionError(await readMeshyError(response), "failed")).toMatchObject({
    error: { code: "invalid_input" },
  });
  const denied = Response.json(
    { type: "permission_denied", code: "ip_not_authorized", message: "IP" },
    { status: 403 },
  );
  expect(toProviderExecutionError(await readMeshyError(denied), "failed")).toMatchObject({
    error: { code: "provider_error" },
  });
});
