import { describe, expect, it } from "vitest";
import { clockifyActionHandlers } from "./runtime.ts";

describe("Clockify create_time_entry", () => {
  it("sends custom field values in the documented customFields request field", async () => {
    let body: Record<string, unknown> | undefined;
    const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      expect(input.toString()).toBe("https://api.clockify.me/api/v1/workspaces/workspace/user/user/time-entries");
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("x-api-key")).toBe("clockify-key");
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ id: "entry-1" });
    };

    await clockifyActionHandlers.create_time_entry(
      {
        workspaceId: "workspace",
        userId: "user",
        start: "2026-12-05T09:00:00Z",
        customFieldValues: [{ customFieldId: "field-1", value: "done" }],
      },
      {
        apiKey: "clockify-key",
        fetcher,
      },
    );

    expect(body).toMatchObject({
      start: "2026-12-05T09:00:00Z",
      customFields: [{ customFieldId: "field-1", value: "done" }],
    });
    expect(body).not.toHaveProperty("customFieldValues");
  });
});
