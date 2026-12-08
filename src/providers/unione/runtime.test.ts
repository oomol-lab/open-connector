import { describe, expect, it } from "vitest";
import { credentialValidators } from "./executors.ts";
import { unioneActionHandlers } from "./runtime.ts";

function context(respond: () => Response, seen: string[] = []) {
  return {
    apiKey: "unione-api-key",
    fetcher: (async (url: string | URL | Request) => {
      seen.push(url.toString());
      return respond();
    }) as typeof fetch,
  };
}

describe("UniOne request paths", () => {
  it("keeps the transactional API prefix for account info", async () => {
    const seen: string[] = [];
    await unioneActionHandlers.get_account_info!(
      {},
      context(() => Response.json({ status: "success", user_id: 1 }), seen),
    );

    expect(new URL(seen[0]!).pathname).toBe("/en/transactional/api/v1/system/info.json");
  });

  it("keeps the transactional API prefix when sending email", async () => {
    const seen: string[] = [];
    await unioneActionHandlers.send_email!(
      { message: { subject: "Hello", from_email: "sender@example.com" } },
      context(() => Response.json({ status: "success", job_id: "job-1" }), seen),
    );

    expect(new URL(seen[0]!).pathname).toBe("/en/transactional/api/v1/email/send.json");
  });

  it("keeps the transactional API prefix during credential validation", async () => {
    const seen: string[] = [];
    await credentialValidators.apiKey!(
      { apiKey: "unione-api-key", values: {} },
      context(() => Response.json({ status: "success", user_id: 1 }), seen),
    );

    expect(new URL(seen[0]!).pathname).toBe("/en/transactional/api/v1/system/info.json");
  });
});
