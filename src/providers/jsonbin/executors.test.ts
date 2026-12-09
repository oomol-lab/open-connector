import { describe, expect, it } from "vitest";
import { jsonbinActionHandlers } from "./executors.ts";

describe("JSONBin read_bin version", () => {
  it("requests the version as the documented path segment", async () => {
    let requestedUrl = "";
    await jsonbinActionHandlers.read_bin(
      { binId: "65f1c0de9d312b3f1f0e5b8a", version: "3" },
      {
        apiKey: "jsonbin-master-key",
        fetcher: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          requestedUrl = request.url;
          expect(request.method).toBe("GET");
          expect(request.headers.get("x-master-key")).toBe("jsonbin-master-key");
          return Response.json({ record: { version: 3 }, metadata: { id: "65f1c0de9d312b3f1f0e5b8a" } });
        },
      },
    );

    expect(requestedUrl).toBe("https://api.jsonbin.io/v3/b/65f1c0de9d312b3f1f0e5b8a/3");
  });
});
