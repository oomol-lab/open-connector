import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { describe, expect, it } from "vitest";
import { mailmanapiActionHandlers } from "./executors.ts";

const address = { name: "R. Okafor", line1: "700 Poplar St", city: "Macon", state: "GA", zip: "31201" };
const letter = {
  idempotency_key: "invoice-1042-reminder",
  service: "first_class",
  to: address,
  from: address,
  text: "Dear R. Okafor, ...",
  send: true,
};

function refusing(status: number, code: string): ApiKeyProviderContext {
  const error = { code, message: "Nothing was sent.", fix: "See the draft.", draft: { id: "mp_1" } };
  return { apiKey: "mm_live_key", fetcher: async () => Response.json({ error }, { status }) };
}

describe("MailmanAPI letters", () => {
  it("sends the idempotency key as a header and keeps it out of the body", async () => {
    let sent: RequestInit | undefined;
    await mailmanapiActionHandlers.create_letter(letter, {
      apiKey: "mm_live_key",
      fetcher: async (_url, init) => {
        sent = init;
        return Response.json({ id: "mp_1" });
      },
    });

    expect(sent?.headers).toMatchObject({ "idempotency-key": "invoice-1042-reminder" });
    expect(JSON.parse(String(sent?.body))).not.toHaveProperty("idempotency_key");
  });

  it.each([
    { status: 409, code: "insufficient_balance", expected: { status: 402, code: "insufficient_credit" } },
    { status: 409, code: "spending_cap_reached", expected: { status: 402, code: "insufficient_credit" } },
    // The key works, so the account must not be asked to reconnect.
    { status: 403, code: "approval_required", expected: { status: 400 } },
  ])("maps $code and keeps the saved draft in the details", async ({ status, code, expected }) => {
    await expect(mailmanapiActionHandlers.create_letter(letter, refusing(status, code))).rejects.toMatchObject({
      ...expected,
      message: "Nothing was sent. See the draft.",
      details: { error: { draft: { id: "mp_1" } } },
    });
  });
});
