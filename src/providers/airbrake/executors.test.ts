import type { ProviderFetch } from "../provider-runtime.ts";

import { describe, expect, it } from "vitest";
import { airbrakeActionHandlers } from "./executors.ts";

describe("airbrake get_notice_status", () => {
  it("reads the documented code field from the notice status response", async () => {
    const fetcher = stubAirbrakeResponse({ code: "processed", groupId: "1" });

    const result = await airbrakeActionHandlers.get_notice_status!(
      { projectId: 1, noticeUuid: "notice-uuid" },
      { apiKey: "test-key", fetcher },
    );

    expect(result).toMatchObject({ status: "processed", groupId: 1 });
  });
});

function stubAirbrakeResponse(payload: unknown): ProviderFetch {
  return async () => new Response(JSON.stringify(payload), { status: 200 });
}
