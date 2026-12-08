import { expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { tripo3dActions as actions } from "./actions.ts";
import { tripo3dActionHandlers } from "./runtime.ts";

it("rejects inferred P2 multiview while preserving inferred text and single-image modes", () => {
  const action = actions.find((action) => action.name === "submit_3d_generation")!;
  expect(
    validateActionInput(action, {
      model: "P2-20260801",
      imageUrls: ["https://example.com/a.png", "https://example.com/b.png"],
    }).valid,
  ).toBe(false);
  expect(validateActionInput(action, { model: "P2-20260801", prompt: "A chair" }).valid).toBe(true);
  expect(validateActionInput(action, { model: "P2-20260801", imageUrl: "https://example.com/a.png" }).valid).toBe(true);
});

it.each([
  [401, 2, "authorization_failed"],
  [401, 1002, "authorization_failed"],
  [401, 999, "provider_error"],
  [403, 2010, "insufficient_credit"],
  [403, 999, "provider_error"],
  [400, 1004, "invalid_input"],
  [404, 2001, "invalid_input"],
  [429, 1007, "rate_limited"],
])("classifies HTTP %s with official code %s as %s", async (status, code, expected) => {
  await expect(
    tripo3dActionHandlers.get_3d_task(
      { taskId: "task" },
      {
        apiKey: "key",
        fetcher: async () => Response.json({ code, message: "upstream error" }, { status: Number(status) }),
      },
    ),
  ).rejects.toMatchObject({ code: expected });
});
