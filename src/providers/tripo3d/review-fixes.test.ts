import { expect, it } from "vitest";
import { tripo3dActionHandlers } from "./runtime.ts";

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
