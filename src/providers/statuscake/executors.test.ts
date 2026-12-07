import { describe, expect, it } from "vitest";
import { statuscakeActionHandlers } from "./executors.ts";

describe("StatusCake uptime status codes", () => {
  it("sends accepted status codes as the documented comma separated field", async () => {
    let body = "";
    await statuscakeActionHandlers.create_uptime_test!(
      {
        name: "example",
        test_type: "HTTP",
        website_url: "https://example.com",
        check_rate: 300,
        status_codes: [200, 301],
      },
      {
        apiKey: "statuscake-token",
        fetcher: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          expect(request.url).toBe("https://api.statuscake.com/v1/uptime");
          expect(request.method).toBe("POST");
          expect(request.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
          body = await request.text();
          return Response.json({ data: { new_id: "123" } });
        },
      },
    );

    const form = new URLSearchParams(body);
    expect(form.get("status_codes_csv")).toBe("200,301");
    expect(form.has("status_codes[]")).toBe(false);
  });
});
