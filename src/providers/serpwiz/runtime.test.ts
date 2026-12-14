import { expect, it } from "vitest";
import { validateSerpwizCredential } from "./runtime.ts";

it("distinguishes an unverified email from a rejected key while connecting", async () => {
  for (const [status, code, expected] of [
    [403, "email_unverified", "provider_error"],
    [401, "unauthorized", "invalid_input"],
  ] as const) {
    await expect(
      validateSerpwizCredential("key", async () => Response.json({ error: { code } }, { status })),
    ).rejects.toMatchObject({ code: expected });
  }
});
