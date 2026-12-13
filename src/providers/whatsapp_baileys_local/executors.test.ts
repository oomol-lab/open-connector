import { afterEach, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

afterEach(() => vi.unstubAllEnvs());

it("rejects all actions before accessing local data unless the host opts in", async () => {
  vi.stubEnv("OOMOL_CONNECT_ENABLE_WHATSAPP_BAILEYS_LOCAL", undefined);
  const execute = Object.values(executors);
  expect(execute.length).toBeGreaterThan(0);
  for (const action of execute) {
    const result = await action({}, { getCredential: async () => undefined });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "authorization_failed",
        message: expect.stringContaining("OOMOL_CONNECT_ENABLE_WHATSAPP_BAILEYS_LOCAL"),
      },
    });
  }
});
